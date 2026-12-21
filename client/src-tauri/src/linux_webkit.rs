//! Wayland WebKitGTK renderer defaults.
//!
//! WebKitGTK's DMA-BUF path can lose sync with the compositor: the process stays
//! alive while the window stops updating. Shared-memory transport avoids that
//! freeze. Apply the environment before GTK / WebKit initialize.

const WAYLAND_DISPLAY: &str = "WAYLAND_DISPLAY";
const GDK_BACKEND: &str = "GDK_BACKEND";
const XDG_SESSION_TYPE: &str = "XDG_SESSION_TYPE";
const FORCE_SHARED_MEMORY: &str = "WEBKIT_DMABUF_RENDERER_FORCE_SHM";
const DISABLE_DMABUF: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
const FORCE_DMABUF: &str = "WEBKIT_FORCE_DMABUF_RENDERER";

#[derive(Debug, PartialEq, Eq)]
enum RenderingPlan {
    ForceSharedMemory,
    PreserveEnvironment,
}

fn backend_allows_wayland(backends: &str) -> bool {
    backends.split(',').any(|backend| {
        let backend = backend.trim();
        backend == "*" || backend.eq_ignore_ascii_case("wayland")
    })
}

fn session_uses_wayland(
    gdk_backend: Option<&str>,
    wayland_display: Option<&str>,
    xdg_session_type: Option<&str>,
) -> bool {
    if let Some(backends) = gdk_backend {
        return backend_allows_wayland(backends);
    }
    if wayland_display.is_some_and(|display| !display.is_empty()) {
        return true;
    }
    xdg_session_type.is_some_and(|kind| kind.trim().eq_ignore_ascii_case("wayland"))
}

fn rendering_plan(
    force_shm: Option<&str>,
    disable_dmabuf: Option<&str>,
    force_dmabuf: Option<&str>,
    gdk_backend: Option<&str>,
    wayland_display: Option<&str>,
    xdg_session_type: Option<&str>,
) -> RenderingPlan {
    // Any existing value is an operator override, including `0` and empty.
    if force_shm.is_some() || disable_dmabuf.is_some() || force_dmabuf.is_some() {
        return RenderingPlan::PreserveEnvironment;
    }
    if session_uses_wayland(gdk_backend, wayland_display, xdg_session_type) {
        RenderingPlan::ForceSharedMemory
    } else {
        RenderingPlan::PreserveEnvironment
    }
}

fn env_utf8(name: &str) -> Option<String> {
    std::env::var(name).ok()
}

/// Select a compatible WebKitGTK transport before GTK initialization.
pub fn configure_for_session() {
    let force_shm = env_utf8(FORCE_SHARED_MEMORY);
    let disable_dmabuf = env_utf8(DISABLE_DMABUF);
    let force_dmabuf = env_utf8(FORCE_DMABUF);
    let gdk_backend = env_utf8(GDK_BACKEND);
    let wayland_display = env_utf8(WAYLAND_DISPLAY);
    let xdg_session_type = env_utf8(XDG_SESSION_TYPE);
    if rendering_plan(
        force_shm.as_deref(),
        disable_dmabuf.as_deref(),
        force_dmabuf.as_deref(),
        gdk_backend.as_deref(),
        wayland_display.as_deref(),
        xdg_session_type.as_deref(),
    ) == RenderingPlan::ForceSharedMemory
    {
        std::env::set_var(FORCE_SHARED_MEMORY, "1");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wayland_session_forces_shared_memory() {
        assert_eq!(
            rendering_plan(None, None, None, None, Some("wayland-0"), Some("wayland")),
            RenderingPlan::ForceSharedMemory
        );
    }

    #[test]
    fn explicit_wayland_backend_forces_shared_memory_without_display() {
        assert_eq!(
            rendering_plan(None, None, None, Some("wayland"), None, None),
            RenderingPlan::ForceSharedMemory
        );
    }

    #[test]
    fn x11_backend_keeps_the_default_renderer() {
        assert_eq!(
            rendering_plan(
                None,
                None,
                None,
                Some("x11"),
                Some("wayland-0"),
                Some("wayland")
            ),
            RenderingPlan::PreserveEnvironment
        );
    }

    #[test]
    fn x11_session_keeps_the_default_renderer() {
        assert_eq!(
            rendering_plan(None, None, None, None, None, Some("x11")),
            RenderingPlan::PreserveEnvironment
        );
    }

    #[test]
    fn existing_renderer_overrides_are_preserved() {
        assert_eq!(
            rendering_plan(Some("0"), None, None, None, Some("wayland-0"), None),
            RenderingPlan::PreserveEnvironment
        );
        assert_eq!(
            rendering_plan(None, Some("1"), None, None, Some("wayland-0"), None),
            RenderingPlan::PreserveEnvironment
        );
        assert_eq!(
            rendering_plan(None, None, Some("1"), None, Some("wayland-0"), None),
            RenderingPlan::PreserveEnvironment
        );
    }
}
