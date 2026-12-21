import { create } from 'zustand';
import { toast } from 'sonner';
import { useAppStore } from '@/stores/appStore';
import {
  EXPLORATION_INSTANCE_ID as instanceId,
  agentExplorationFeatures,
  canRemindStarOrder,
  hasAgentExploration,
} from '@/types/exploration';
import { normalizeAgentConfigs, type SelectedTask } from '@/types/interface';
import {
  connectPreferredController,
  getLinuxDiscoveryNeeds,
  requiresUnlockedWorkstation,
  resolvePreferredController,
} from '@/utils/controller';
import { computeResourcePaths } from '@/utils/resourcePath';
import { generateTaskPipelineOverride } from '@/utils/pipelineOverride';
import { findLockedRunBlocker } from '@/utils/lockedSecrets';
import { buildPiEnvVars } from '@/utils/piEnv';
import i18n, { getInterfaceLangKey } from '@/i18n';
import { isTauri } from '@/utils/paths';
import { loggers } from '@/utils/logger';
import { startGlobalCallbackListener, waitForCtrlResult, waitForResResult } from '@/components/connection/callbackCache';
import { maaService } from './maaService';
import { syncDisplayProfile } from './displayProfileService';
import { stopInstanceTasks } from './taskStopService';

type AssistPhase = 'off' | 'waiting' | 'starting' | 'running' | 'paused' | 'stopping' | 'error';
type Status = AssistPhase;

type WindowHold =
  | { kind: 'none' }
  | { kind: 'update' }
  | { kind: 'daily'; count: number; update: boolean };

type AssistSession =
  | { kind: 'none' }
  | { kind: 'preparing'; runId: string }
  | { kind: 'active'; runId: string; settings: string };

type AssistRuntime = {
  enabled: boolean;
  phase: AssistPhase;
  session: AssistSession;
  hold: WindowHold;
  instanceCreated: boolean;
  resourceKey: string;
  portalArmed: boolean;
  revision: number;
  error: string;
  monitor: { stop: () => void } | null;
};

export const useExplorationStore = create<{
  enabled: boolean;
  status: Status;
  runId?: string;
  error: string;
}>(() => ({ enabled: false, status: 'off', error: '' }));

export function getExplorationStatusLabel(status: Status): string {
  return i18n.t(`residentAssist.status.${status}`);
}

export const explorationStatusLabels: Record<Status, string> = {
  off: '已关闭', starting: '启动中', running: '运行中', waiting: '等待游戏', paused: '日常期间暂停', stopping: '停止中', error: '启动或运行失败',
};

const runtime: AssistRuntime = {
  enabled: false,
  phase: 'off',
  session: { kind: 'none' },
  hold: { kind: 'none' },
  instanceCreated: false,
  resourceKey: '',
  portalArmed: false,
  revision: 0,
  error: '',
  monitor: null,
};

let queue: Promise<unknown> = Promise.resolve();

function serialize<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work);
  queue = result.catch(() => {});
  return result;
}

function projectStore() {
  useExplorationStore.setState({
    enabled: runtime.enabled,
    status: runtime.phase,
    runId: runtime.session.kind === 'active' ? runtime.session.runId : undefined,
    error: runtime.error,
  });
}

function writePhase(phase: AssistPhase, error = '') {
  runtime.phase = phase;
  runtime.error = error;
  projectStore();
}

function sessionRunId(): string | undefined {
  return runtime.session.kind === 'none' ? undefined : runtime.session.runId;
}

function sessionIsActive(): boolean {
  return runtime.session.kind === 'active';
}

function appliedSettings(): string {
  return runtime.session.kind === 'active' ? runtime.session.settings : '';
}

function dailyHoldCount(hold: WindowHold = runtime.hold): number {
  return hold.kind === 'daily' ? hold.count : 0;
}

function holdHasUpdate(hold: WindowHold = runtime.hold): boolean {
  return hold.kind === 'update' || (hold.kind === 'daily' && hold.update);
}

function addDailyHold(hold: WindowHold): WindowHold {
  if (hold.kind === 'daily') return { kind: 'daily', count: hold.count + 1, update: hold.update };
  if (hold.kind === 'update') return { kind: 'daily', count: 1, update: true };
  return { kind: 'daily', count: 1, update: false };
}

function releaseDailyHold(hold: WindowHold): WindowHold {
  if (hold.kind !== 'daily') return hold;
  if (hold.count > 1) return { kind: 'daily', count: hold.count - 1, update: hold.update };
  return hold.update ? { kind: 'update' } : { kind: 'none' };
}

function addUpdateHold(hold: WindowHold): WindowHold {
  if (hold.kind === 'daily') return { kind: 'daily', count: hold.count, update: true };
  if (hold.kind === 'update') return hold;
  return { kind: 'update' };
}

function releaseUpdateHold(hold: WindowHold): WindowHold {
  if (hold.kind === 'update') return { kind: 'none' };
  if (hold.kind === 'daily') return { kind: 'daily', count: hold.count, update: false };
  return hold;
}

function dailyBusy() {
  return dailyHoldCount() > 0 || useAppStore.getState().instances.some((instance) => instance.isRunning);
}

type CleanupCause = 'failed' | 'completed' | 'explorationRestart';

function cleanupAction(cause?: CleanupCause) {
  if (cause === 'completed') return 'collect';
  if (cause === 'explorationRestart') return 'explorationRestart';
  if (!sessionIsActive()) return cause === 'failed' ? 'preparationFailed' : 'preparationCancelled';
  // While the preference stays enabled, releasing the window is temporary.
  return runtime.enabled ? 'explorationRestart' : 'stop';
}

async function stop(destroy = false, cause?: CleanupCause) {
  const runId = sessionRunId();
  if (!runtime.instanceCreated) {
    runtime.session = { kind: 'none' };
    projectStore();
    return;
  }
  // Await the Python action's finally blocks (input release and overlay close)
  // before allowing a daily controller to acquire the window.
  if (runId && !await stopInstanceTasks(instanceId, runId, cleanupAction(cause))) {
    throw new Error(i18n.t('residentAssist.error.stopTimeout'));
  }
  runtime.session = { kind: 'none' };
  projectStore();
  // Controller 仍在连接池中：日常结束后重连不会再次弹出 Portal 授权框。
  if (!destroy) runtime.portalArmed = true;
  if (destroy) {
    await maaService.destroyInstance(instanceId);
    runtime.instanceCreated = false;
    runtime.resourceKey = '';
  }
}

class Superseded extends Error {}

function isReminderOnly(settings = useAppStore.getState().explorationSettings) {
  return settings.AssistStarOrder && !hasAgentExploration(settings);
}

async function reconcile() {
  // 用户关掉辅助优先于「更新暂停」：暂停期间关开关也要真的 stop(true) 并落到 off。
  if (!runtime.enabled) {
    await stop(true);
    writePhase('off');
    return;
  }
  if (holdHasUpdate()) {
    await stop();
    writePhase('paused');
    return;
  }
  const settings = useAppStore.getState().explorationSettings;
  if (isReminderOnly(settings)) {
    await stop(true, 'explorationRestart');
    if (!canRemindStarOrder) {
      // Keep the Windows preference in the shared config without starting a local task.
      runtime.enabled = false;
      writePhase('off');
    } else if (runtime.phase !== 'running') {
      writePhase('running');
    }
    return;
  }
  if (dailyBusy()) {
    await stop();
    writePhase('paused');
    return;
  }
  const backend = await maaService.getAllStates();
  const state = useAppStore.getState();
  // A settings edit during the query belongs to the next monitor pass.
  if (state.explorationSettings !== settings) return;
  if (!backend) {
    writePhase('waiting');
    return;
  }
  if (Object.entries(backend.instances).some(([id, instance]) => id !== instanceId && instance.isRunning)) {
    await stop();
    writePhase('paused');
    return;
  }
  const activeInstance = state.instances.find((item) => item.id === state.activeInstanceId);
  const preferredName = state.activeInstanceId
    ? state.selectedController[state.activeInstanceId]
    : undefined;
  // 切换控制器/GameScope 实例/Portal 时必须重连，不能只比较辅助开关。
  // 由宿主管理的选项无需重启常驻辅助。
  const {
    TaskKeepAwake: _keepAwake,
    TaskUidMask: _uidMask,
    TaskUidMaskStyle: _uidMaskStyle,
    TaskUidMaskColor: _uidMaskColor,
    ...assistOptions
  } = state.globalOptionValues;
  const signature = JSON.stringify([
    agentExplorationFeatures.map(({ key }) => settings[key]),
    assistOptions,
    preferredName || activeInstance?.controllerName || '',
    activeInstance?.savedDevice ?? null,
  ]);
  if (sessionIsActive() && !backend.instances[instanceId]?.isRunning) {
    const result = backend.instances[instanceId]?.taskRunState;
    if (result?.overallStatus === 'Succeeded' || result?.statuses[instanceId] === 'succeeded') {
      runtime.revision++;
      // The game window can close while the user still wants assistance on
      // the next launch. Keep the preference enabled and wait for reconnection.
      writePhase('stopping');
      await stop(true, 'completed');
      writePhase('paused');
      return;
    }
    throw new Error(i18n.t('residentAssist.error.ended'));
  }
  if (sessionIsActive() && signature === appliedSettings()) {
    if (runtime.phase !== 'running') writePhase('running');
    return;
  }
  if (sessionIsActive()) await stop();
  const currentRevision = runtime.revision;
  const check = () => {
    if (!runtime.enabled || dailyBusy() || holdHasUpdate() || runtime.revision !== currentRevision) {
      throw new Superseded();
    }
    if (isReminderOnly()) throw new Superseded();
  };
  check();
  if (!hasAgentExploration(settings)) throw new Error(i18n.t('residentAssist.error.noFeatureEnabled'));
  const pi = state.projectInterface;
  const controller = resolvePreferredController(
    pi?.controller ?? [],
    preferredName || activeInstance?.controllerName,
  );
  const resource = pi?.resource[0];
  if (!pi || !controller || !resource) throw new Error(i18n.t('residentAssist.error.missingEnv'));
  const linuxNeeds = controller.type === 'Linux' ? getLinuxDiscoveryNeeds(controller) : null;
  if (linuxNeeds?.isPortal && !runtime.portalArmed) {
    writePhase('waiting');
    return;
  }
  if (!state.maaInitialized) await maaService.init();
  check();
  // This runs every second while waiting, so nothing visible or costly happens before a window exists.
  const connection = await connectPreferredController(
    controller,
    activeInstance?.savedDevice,
    { mode: state.hdrCaptureMode, brightness: state.hdrBrightness },
    { quiet: true },
  );
  if (!connection) {
    await stop(true);
    writePhase('waiting');
    return;
  }
  // 用户显式启用的这一次 Portal 发现已完成；后续由连接池复用，避免重复授权。
  if (linuxNeeds?.isPortal) runtime.portalArmed = false;
  check();
  writePhase('starting');
  if (requiresUnlockedWorkstation(controller.type) && await maaService.isWorkstationLocked()) {
    throw new Error(i18n.t('residentAssist.error.workstationLocked'));
  }
  await startGlobalCallbackListener();
  if (!runtime.instanceCreated) {
    await maaService.createInstance(instanceId);
    runtime.instanceCreated = true;
  }
  check();
  const runId = await maaService.beginManual(instanceId);
  runtime.session = { kind: 'preparing', runId };
  projectStore();
  check();
  const ctrlId = await maaService.connectController(instanceId, connection.config, runId);
  state.registerCtrlIdName(instanceId, ctrlId, connection.deviceName, connection.targetType);
  if (await waitForCtrlResult(ctrlId) !== 'succeeded') throw new Error(i18n.t('residentAssist.error.connectFailed'));
  await syncDisplayProfile(instanceId);
  check();
  const paths = computeResourcePaths(resource, controller, state.basePath);
  const nextResourceKey = JSON.stringify(paths);
  if (runtime.resourceKey !== nextResourceKey) {
    const ids = await maaService.loadResource(instanceId, paths, runId);
    const results = await Promise.all(ids.map((id) => waitForResResult(id, 60000)));
    if (!ids.length || results.some((result) => result !== 'succeeded')) throw new Error(i18n.t('residentAssist.error.resourceFailed'));
    runtime.resourceKey = nextResourceKey;
  }
  check();
  const assistTaskLabel = i18n.t('residentAssist.taskName');
  const task: SelectedTask = {
    id: instanceId, taskName: 'exploration', enabled: true, expanded: false,
    optionValues: Object.fromEntries(agentExplorationFeatures.map(({ key }) => [key, { type: 'switch', value: settings[key] }])),
  };
  const runtimeInterface = { ...pi, task: [...pi.task, {
    name: 'exploration', label: assistTaskLabel, entry: 'MaaPetit_Exploration', option: agentExplorationFeatures.map(({ key }) => key),
  }] };
  const envs = buildPiEnvVars({
    projectInterface: pi, controllerName: controller.name, resourceName: resource.name,
    language: state.language, maaVersion: state.maaVersion,
    translations: state.interfaceTranslations[getInterfaceLangKey(state.language)],
  });
  const lockedBlocker = findLockedRunBlocker(
    { id: instanceId },
    [task],
    [],
    state.lockedSecrets,
    runtimeInterface,
  );
  if (lockedBlocker) {
    throw new Error(i18n.t('config.lockedRunBlocked', { label: lockedBlocker.label }));
  }
  state.registerEntryTaskName('MaaPetit_Exploration', assistTaskLabel);
  const ids = await maaService.startTasks(instanceId, [{
    entry: 'MaaPetit_Exploration', task_name: 'exploration', selected_task_id: instanceId,
    pipeline_override: generateTaskPipelineOverride(task, runtimeInterface, controller.name, resource.name, state.globalOptionValues),
  }], normalizeAgentConfigs(pi.agent), state.basePath, state.tcpCompatMode, envs, { name: controller.name, type: controller.type }, undefined, runId);
  ids.forEach((id) => state.registerTaskIdName(id, assistTaskLabel));
  runtime.session = { kind: 'active', runId, settings: signature };
  // A toggle or daily reservation can arrive while the Agent is starting.
  check();
  writePhase('running');
}

async function reconcileSafely() {
  try {
    await reconcile();
  } catch (error) {
    if (error instanceof Superseded) {
      try {
        const reminderOnly = runtime.enabled && isReminderOnly();
        await stop(!runtime.enabled || reminderOnly, reminderOnly ? 'explorationRestart' : undefined);
        writePhase(runtime.enabled ? 'paused' : 'off');
        return;
      } catch (stopError) { error = stopError; }
    }
    runtime.enabled = false;
    try { await stop(true, 'failed'); } catch (cleanupError) { loggers.task.error('辅助功能停止失败:', cleanupError); }
    const message = String(error instanceof Error ? error.message : error);
    writePhase('error', message);
    useAppStore.getState().addLog(instanceId, { type: 'error', message });
    loggers.task.error('辅助功能:', message);
    toast.error(message, { id: 'exploration-error' });
  }
}

export function setExplorationEnabled(enabled: boolean) {
  useAppStore.getState().setExplorationEnabledPreference(enabled);
  if (runtime.enabled === enabled) {
    void serialize(reconcileSafely);
    return;
  }
  runtime.revision++;
  if (enabled) runtime.portalArmed = true;
  runtime.enabled = enabled;
  runtime.error = '';
  writePhase(enabled ? 'starting' : 'stopping');
  void serialize(reconcileSafely);
}

/** Hydrate the persisted preference after the project config is loaded. */
export function initializeExploration(enabled: boolean) {
  runtime.revision++;
  runtime.enabled = enabled;
  runtime.error = '';
  // 持久化偏好恢复不算显式启用：Portal 需等待用户再次开启，避免启动即弹授权框。
  writePhase(enabled ? 'starting' : 'off');
  if (enabled) void serialize(reconcileSafely);
}

export function explorationOwnsWindow() {
  return runtime.session.kind !== 'none';
}

/** 常驻辅助开关是否打开（含 starting / waiting：尚未占用窗口，但轮询随时会拉起任务）。 */
export function explorationEnabled() {
  return useExplorationStore.getState().enabled;
}

/**
 * 暂停常驻辅助，给更新安装让出窗口。持久化的开关保持原样，
 * 重启后由 initializeExploration 自动恢复，用户设置不会丢。
 */
export async function suspendExplorationForUpdate(): Promise<boolean> {
  if (!useExplorationStore.getState().enabled) {
    return false;
  }
  runtime.revision++;
  runtime.hold = addUpdateHold(runtime.hold);
  try {
    await serialize(reconcile);
  } catch (error) {
    runtime.hold = releaseUpdateHold(runtime.hold);
    throw error;
  }
  return true;
}

/** 安装没有走到重启（失败、外部安装器接管）时，把辅助交还回去。 */
export function resumeExplorationAfterUpdate() {
  if (!holdHasUpdate()) {
    return;
  }
  runtime.hold = releaseUpdateHold(runtime.hold);
  runtime.revision++;
  void serialize(reconcileSafely);
}

/** Reserve the window before prerequisites, connection changes, or task submission. */
export function dailyWindowReserved() {
  return dailyHoldCount() > 0;
}

/** Run other window work (e.g. idle release) in the same queue as reservations, so it never overlaps a task start. */
export function queueWindowWork<T>(work: () => Promise<T>): Promise<T> {
  return serialize(work);
}

export async function reserveDailyWindow(): Promise<() => void> {
  runtime.hold = addDailyHold(runtime.hold);
  runtime.revision++;
  try {
    await serialize(reconcile);
  } catch (error) {
    runtime.hold = releaseDailyHold(runtime.hold);
    throw error;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    runtime.hold = releaseDailyHold(runtime.hold);
    // The backend owns task completion. The monitor resumes after it is idle.
  };
}

export function monitorExploration(): () => void {
  if (!isTauri()) return () => {};
  if (runtime.monitor) return runtime.monitor.stop;
  let pending = false;
  const timer = window.setInterval(() => {
    if (pending || holdHasUpdate() || !runtime.enabled) return;
    pending = true;
    void serialize(reconcileSafely).finally(() => { pending = false; });
  }, 1000);
  const stopMonitor = () => {
    window.clearInterval(timer);
    if (runtime.monitor?.stop === stopMonitor) runtime.monitor = null;
  };
  runtime.monitor = { stop: stopMonitor };
  return stopMonitor;
}
