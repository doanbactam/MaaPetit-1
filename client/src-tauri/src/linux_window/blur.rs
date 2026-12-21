use super::Chrome;
use gdk_wayland_sys::{
    gdk_wayland_display_get_type, gdk_wayland_display_get_wl_display,
    gdk_wayland_window_get_wl_surface,
};
use gtk::{
    glib::{
        source::unix_fd_add_local,
        translate::{IntoGlib, ToGlibPtr},
        ControlFlow::{Break, Continue},
        IOCondition,
    },
    prelude::*,
    ApplicationWindow,
};
use std::{
    cell::{Cell, RefCell},
    os::fd::{AsFd, AsRawFd},
    rc::Rc,
};
use tauri::WebviewWindow;
use wayland_client::{
    backend::{Backend, ObjectId},
    delegate_noop,
    protocol::{
        wl_compositor::WlCompositor,
        wl_region::WlRegion,
        wl_registry::{self, WlRegistry},
        wl_surface::WlSurface,
    },
    Connection, Dispatch, DispatchError, EventQueue, Proxy, QueueHandle,
    WEnum::Value,
};
use wayland_protocols::ext::background_effect::v1::client::{
    ext_background_effect_manager_v1::{
        Capability, Event::Capabilities, ExtBackgroundEffectManagerV1 as Effects,
    },
    ext_background_effect_surface_v1::ExtBackgroundEffectSurfaceV1 as Effect,
};
use wayland_protocols_plasma::blur::client::{
    org_kde_kwin_blur::OrgKdeKwinBlur as Blur,
    org_kde_kwin_blur_manager::OrgKdeKwinBlurManager as KWin,
};
use Manager::{Plasma, Standard};

/// GDK keeps the display across hides but replaces the wl_surface on every map.
pub(super) fn install(native: &ApplicationWindow, window: &WebviewWindow, chrome: &Chrome) {
    let Some(connection) = connection(&native.display()) else {
        return;
    };
    // Share GDK's wl_display, but never read or roundtrip on this socket.
    // GDK owns the reader; a blocking roundtrip here can freeze the GTK loop.
    let queue = connection.new_event_queue();
    let registry = connection.display().get_registry(&queue.handle(), ());
    let _ = connection.flush();
    let fd = connection.as_fd().as_raw_fd();
    let session = Rc::new(RefCell::new(Some(Session {
        connection,
        state: State {
            registry: Some(registry),
            ..State::default()
        },
        queue,
    })));
    let chrome = chrome.clone();
    let window = window.clone();
    let mapped = Rc::clone(&session);
    let on_map = chrome.clone();
    let webview = window.clone();
    native.connect_map(move |native| {
        let mut slot = mapped.borrow_mut();
        let Some(session) = slot.as_mut() else {
            return;
        };
        let surface = native
            .window()
            .and_then(|w| surface(&session.connection, &w));
        session.state.attach(surface, &session.queue.handle());
        session.flush();
        let enabled = session.state.enabled();
        drop(slot);
        on_map.set_blur(&webview, enabled);
    });
    let unmapped = Rc::clone(&session);
    native.connect_unmap(move |_| {
        if let Some(session) = unmapped.borrow_mut().as_mut() {
            session.state.detach();
            session.flush();
        }
    });

    // Watch at idle priority so GDK's default-priority source reads first.
    // This callback only drains events already queued for our objects.
    let source = Rc::new(Cell::new(None));
    let running = Rc::clone(&source);
    let events = Rc::clone(&session);
    let widget = native.downgrade();
    let errors = IOCondition::HUP | IOCondition::ERR | IOCondition::NVAL;

    let watch = unix_fd_add_local(fd, IOCondition::IN | errors, move |_, condition| {
        let mut slot = events.borrow_mut();
        let Some(session) = slot.as_mut() else {
            return Break;
        };
        if !condition.intersects(errors) {
            if let Ok(changed) = session.dispatch() {
                let enabled = session.state.enabled();
                drop(slot);
                if changed {
                    chrome.set_blur(&window, enabled);
                    if let Some(native) = widget.upgrade() {
                        native.queue_draw();
                    }
                }
                return Continue;
            }
        }
        running.take();
        if let Some(session) = slot.take() {
            session.close();
        }
        chrome.set_blur(&window, false);
        Break
    });
    lower_watch_priority(&watch);
    source.set(Some(watch));
    native.connect_destroy(move |_| {
        if let Some(id) = source.take() {
            id.remove();
        }
        if let Some(session) = session.borrow_mut().take() {
            session.close();
        }
    });
}

fn lower_watch_priority(source_id: &gtk::glib::SourceId) {
    let Some(source) = gtk::glib::MainContext::default().find_source_by_id(source_id) else {
        return;
    };
    // SAFETY: the source was just attached to the default main context.
    unsafe {
        gtk::glib::ffi::g_source_set_priority(
            source.to_glib_none().0,
            gtk::glib::ffi::G_PRIORITY_DEFAULT_IDLE,
        );
    }
}

fn connection(display: &gdk::Display) -> Option<Connection> {
    // SAFETY: GTK owns this display. The private queue is confined to GTK's
    // thread and is torn down on window destruction, before GDK disconnects.
    unsafe {
        if display.type_().into_glib() != gdk_wayland_display_get_type() {
            return None;
        }
        let ptr = gdk_wayland_display_get_wl_display(display.as_ptr().cast());
        if ptr.is_null() {
            return None;
        }
        Some(Connection::from_backend(Backend::from_foreign_display(
            ptr.cast(),
        )))
    }
}

fn surface(connection: &Connection, window: &gdk::Window) -> Option<WlSurface> {
    // SAFETY: only called for a mapped GDK window on the same Wayland display.
    // The borrowed surface is forgotten on unmap and never destroyed by us.
    unsafe {
        let ptr = gdk_wayland_window_get_wl_surface(window.as_ptr().cast());
        if ptr.is_null() {
            return None;
        }
        let id = ObjectId::from_ptr(WlSurface::interface(), ptr.cast()).ok()?;
        WlSurface::from_id(connection, id).ok()
    }
}

struct Session {
    connection: Connection,
    state: State,
    queue: EventQueue<State>,
}

impl Session {
    fn dispatch(&mut self) -> Result<bool, DispatchError> {
        let before = self.state.enabled();
        self.queue.dispatch_pending(&mut self.state)?;
        let rebound = self.state.refresh(&self.queue.handle());
        if rebound {
            self.flush();
        }
        Ok(rebound || before != self.state.enabled())
    }

    fn flush(&self) {
        // GDK also flushes this shared socket when it becomes writable.
        let _ = self.queue.flush();
    }

    fn close(mut self) {
        self.state.detach();
        self.state.manager = None;
        self.state.registry = None;
        let _ = self.queue.flush();
    }
}

enum Manager {
    Standard {
        name: u32,
        manager: Effects,
        enabled: bool,
    },
    Plasma {
        name: u32,
        manager: KWin,
    },
}

impl Drop for Manager {
    fn drop(&mut self) {
        if let Standard { manager, .. } = self {
            manager.destroy();
        }
    }
}

enum SurfaceBlur {
    Standard(Effect),
    Plasma(Blur),
}

impl Drop for SurfaceBlur {
    fn drop(&mut self) {
        match self {
            Self::Standard(effect) => effect.destroy(),
            Self::Plasma(effect) => effect.release(),
        }
    }
}

#[derive(Clone)]
struct AdvertisedGlobal {
    name: u32,
    interface: String,
}

#[derive(Default)]
struct State {
    effect: Option<SurfaceBlur>,
    surface: Option<WlSurface>,
    manager: Option<Manager>,
    compositor: Option<WlCompositor>,
    registry: Option<WlRegistry>,
    advertised: Vec<AdvertisedGlobal>,
}

impl State {
    fn enabled(&self) -> bool {
        self.effect.is_some()
            && matches!(
                self.manager,
                Some(Plasma { .. } | Standard { enabled: true, .. })
            )
    }

    fn detach(&mut self) {
        self.effect = None;
        self.surface = None;
    }

    fn attach(&mut self, surface: Option<WlSurface>, handle: &QueueHandle<Self>) {
        self.detach();
        self.surface = surface;
        let Some(surface) = &self.surface else { return };
        self.effect = match &self.manager {
            Some(Standard { manager, .. }) => {
                let Some(compositor) = &self.compositor else {
                    return;
                };
                let effect = manager.get_background_effect(surface, handle, ());
                let region = compositor.create_region(handle, ());
                region.add(0, 0, i32::MAX, i32::MAX);
                effect.set_blur_region(Some(&region));
                region.destroy();
                Some(SurfaceBlur::Standard(effect))
            }
            Some(Plasma { manager, .. }) => {
                let effect = manager.create(surface, handle, ());
                effect.commit();
                Some(SurfaceBlur::Plasma(effect))
            }
            None => None,
        };
    }

    fn advertised_global(&self, interface: &str) -> Option<&AdvertisedGlobal> {
        self.advertised
            .iter()
            .find(|entry| entry.interface == interface)
    }

    fn refresh(&mut self, handle: &QueueHandle<Self>) -> bool {
        let standard = self
            .advertised_global(Effects::interface().name)
            .map(|entry| entry.name);
        let plasma = self
            .advertised_global(KWin::interface().name)
            .map(|entry| entry.name);
        let compositor = self
            .advertised_global(WlCompositor::interface().name)
            .map(|entry| entry.name);
        let Some(registry) = self.registry.clone() else {
            return false;
        };
        let mut rebound = false;
        if self.compositor.is_none() {
            if let Some(compositor_name) = compositor {
                self.compositor = Some(registry.bind(compositor_name, 1, handle, ()));
                rebound = true;
            }
        }
        let current = self.manager.as_ref().map(|active| match active {
            Standard { name, .. } | Plasma { name, .. } => *name,
        });
        if standard.or(plasma) == current {
            if rebound && self.surface.is_some() && self.effect.is_none() {
                let surface = self.surface.take();
                self.attach(surface, handle);
            }
            return rebound;
        }
        let surface = self.surface.take();
        self.effect = None;
        self.manager = if let Some(name) = standard {
            if self.compositor.is_none() {
                if let Some(compositor_name) = compositor {
                    self.compositor = Some(registry.bind(compositor_name, 1, handle, ()));
                }
            }
            Some(Standard {
                name,
                manager: registry.bind(name, 1, handle, ()),
                enabled: false,
            })
        } else {
            plasma.map(|name| Plasma {
                name,
                manager: registry.bind(name, 1, handle, ()),
            })
        };
        self.attach(surface, handle);
        true
    }
}

impl Dispatch<WlRegistry, ()> for State {
    fn event(
        state: &mut Self,
        _: &WlRegistry,
        event: wl_registry::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        match event {
            wl_registry::Event::Global {
                name, interface, ..
            } => {
                if let Some(existing) = state.advertised.iter_mut().find(|entry| entry.name == name)
                {
                    existing.interface = interface;
                } else {
                    state.advertised.push(AdvertisedGlobal { name, interface });
                }
            }
            wl_registry::Event::GlobalRemove { name } => {
                state.advertised.retain(|entry| entry.name != name);
            }
            _ => {}
        }
    }
}

impl Dispatch<Effects, ()> for State {
    fn event(
        state: &mut Self,
        manager: &Effects,
        event: <Effects as Proxy>::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if let Capabilities { flags } = event {
            if let Some(Standard {
                manager: active,
                enabled,
                ..
            }) = &mut state.manager
            {
                if active == manager {
                    *enabled = matches!(flags, Value(caps) if caps.contains(Capability::Blur));
                }
            }
        }
    }
}

delegate_noop!(State: ignore WlCompositor);
delegate_noop!(State: ignore WlRegion);
delegate_noop!(State: ignore Effect);
delegate_noop!(State: ignore KWin);
delegate_noop!(State: ignore Blur);
