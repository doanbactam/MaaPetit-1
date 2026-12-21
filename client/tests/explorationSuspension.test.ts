import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 常驻辅助的 updateSuspended 状态机只依赖「当前是否被更新暂停」与开关偏好，
// 这里把窗口/后端相关依赖整体挡掉，只保留状态迁移本身可观察。
const mocks = vi.hoisted(() => ({
  canRemindStarOrder: true,
  isTauri: false,
  explorationSettings: { AssistDialogue: true } as Record<string, boolean>,
  setExplorationEnabledPreference: vi.fn(),
  getAllStates: vi.fn<() => Promise<{ instances: Record<string, { isRunning: boolean }> } | null>>(async () => null),
  globalOptionValues: {} as Record<string, { type: 'select'; caseName: string } | { type: 'switch'; value: boolean }>,
  beginManual: vi.fn(async () => 'assist-run'),
  connectController: vi.fn(async () => 1),
  connectPreferredController: vi.fn(async () => ({ config: {} })),
  startTasks: vi.fn(async () => [42]),
  stopInstanceTasks: vi.fn(async () => true),
  createInstance: vi.fn(async () => undefined),
  destroyInstance: vi.fn(async () => undefined),
}));

vi.mock('@/stores/appStore', () => ({
  useAppStore: {
    getState: () => ({
      instances: [],
      explorationSettings: mocks.explorationSettings,
      maaInitialized: true,
      projectInterface: { controller: [], resource: [{ name: 'default' }], task: [] },
      globalOptionValues: mocks.globalOptionValues,
      interfaceTranslations: {},
      registerCtrlIdName: vi.fn(),
      registerEntryTaskName: vi.fn(),
      registerTaskIdName: vi.fn(),
      activeInstanceId: '',
      selectedController: {},
      hdrCaptureMode: 'off',
      hdrBrightness: 0,
      addLog: vi.fn(),
      setExplorationEnabledPreference: mocks.setExplorationEnabledPreference,
    }),
  },
}));

vi.mock('../src/services/maaService', () => ({
  maaService: {
    getAllStates: mocks.getAllStates,
    connectController: mocks.connectController,
    loadResource: vi.fn(async () => [2]),
    beginManual: mocks.beginManual,
    startTasks: mocks.startTasks,
    init: vi.fn(async () => undefined),
    destroyInstance: mocks.destroyInstance,
    createInstance: mocks.createInstance,
  },
}));

vi.mock('../src/services/displayProfileService', () => ({ syncDisplayProfile: vi.fn() }));
vi.mock('../src/services/taskStopService', () => ({ stopInstanceTasks: mocks.stopInstanceTasks }));
vi.mock('../src/services/taskService', () => ({ taskService: {} }));
vi.mock('@/components/connection/callbackCache', () => ({
  startGlobalCallbackListener: vi.fn(),
  waitForCtrlResult: vi.fn(async () => 'succeeded'),
  waitForResResult: vi.fn(async () => 'succeeded'),
}));
vi.mock('@/utils/controller', () => ({
  connectPreferredController: mocks.connectPreferredController,
  getLinuxDiscoveryNeeds: () => null,
  requiresUnlockedWorkstation: () => false,
  resolvePreferredController: () => ({ type: 'Win32', name: 'test' }),
}));
vi.mock('@/utils/resourcePath', () => ({ computeResourcePaths: () => [] }));
vi.mock('@/utils/pipelineOverride', () => ({ generateTaskPipelineOverride: () => undefined }));
vi.mock('@/utils/piEnv', () => ({ buildPiEnvVars: () => ({}) }));
vi.mock('@/types/exploration', async (original) => ({
  ...await original<typeof import('@/types/exploration')>(),
  get canRemindStarOrder() { return mocks.canRemindStarOrder; },
}));
vi.mock('@/utils/paths', () => ({
  isTauri: () => mocks.isTauri,
  detectPlatform: () => 'windows',
  isLinuxOS: () => false,
  isWindowsOS: () => true,
  isWaylandSession: () => false,
}));
vi.mock('@/utils/logger', () => {
  const stub = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });
  return {
    loggers: { task: stub(), app: stub(), agent: stub() },
    createLogger: () => stub(),
  };
});
vi.mock('sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import {
  explorationEnabled,
  explorationOwnsWindow,
  initializeExploration,
  queueWindowWork,
  reserveDailyWindow,
  resumeExplorationAfterUpdate,
  monitorExploration,
  setExplorationEnabled,
  suspendExplorationForUpdate,
  useExplorationStore,
} from '@/services/explorationService';

import { EXPLORATION_INSTANCE_ID } from '@/types/exploration';

const status = () => useExplorationStore.getState().status;

it('hourly reminder alone never connects a controller or starts an agent', async () => {
  mocks.explorationSettings = { AssistStarOrder: true, starOrderMuted: false };
  try {
    initializeExploration(true);
    await queueWindowWork(async () => {});
    expect(status()).toBe('running');
    expect(mocks.getAllStates).not.toHaveBeenCalled();
    expect(mocks.startTasks).not.toHaveBeenCalled();
    expect(explorationOwnsWindow()).toBe(false);
    setExplorationEnabled(false);
    await queueWindowWork(async () => {});
    expect(status()).toBe('off');
  } finally {
    mocks.explorationSettings = { AssistDialogue: true };
  }
});

it('does not run a restored Windows-only reminder on an unsupported desktop', async () => {
  mocks.canRemindStarOrder = false;
  mocks.explorationSettings = { AssistStarOrder: true, starOrderMuted: true };
  try {
    initializeExploration(true);
    await queueWindowWork(async () => {});
    expect(status()).toBe('off');
    expect(explorationEnabled()).toBe(false);
    expect(mocks.getAllStates).not.toHaveBeenCalled();
    expect(mocks.startTasks).not.toHaveBeenCalled();
  } finally {
    mocks.canRemindStarOrder = true;
    mocks.explorationSettings = { AssistDialogue: true };
  }
});

it('only collects an assist that completed after losing the game window', async () => {
  const ended = { isRunning: false, taskRunState: { overallStatus: 'Succeeded' } };
  mocks.getAllStates.mockResolvedValue({ instances: { [EXPLORATION_INSTANCE_ID]: ended } });
  try {
    initializeExploration(true);
    await queueWindowWork(async () => {});
    expect(status()).toBe('running');
    initializeExploration(true);
    await queueWindowWork(async () => {});
    expect(status()).toBe('paused');
    expect(mocks.stopInstanceTasks).toHaveBeenCalledWith(EXPLORATION_INSTANCE_ID, 'assist-run', 'collect');
  } finally {
    setExplorationEnabled(false);
    await queueWindowWork(async () => {});
    mocks.getAllStates.mockResolvedValue(null);
    vi.clearAllMocks();
  }
});

it('releases a running assist silently for daily work and updates, then honors manual stop', async () => {
  mocks.getAllStates.mockResolvedValue({ instances: { [EXPLORATION_INSTANCE_ID]: { isRunning: true } } });
  try {
    initializeExploration(true);
    await queueWindowWork(async () => {});
    const release = await reserveDailyWindow();
    release();
    expect(mocks.stopInstanceTasks).toHaveBeenLastCalledWith(EXPLORATION_INSTANCE_ID, expect.any(String), 'explorationRestart');
    initializeExploration(true);
    await queueWindowWork(async () => {});
    mocks.stopInstanceTasks.mockClear();
    expect(await suspendExplorationForUpdate()).toBe(true);
    expect(mocks.stopInstanceTasks).toHaveBeenCalledWith(EXPLORATION_INSTANCE_ID, expect.any(String), 'explorationRestart');
    resumeExplorationAfterUpdate();
    await queueWindowWork(async () => {});
    setExplorationEnabled(false);
    await queueWindowWork(async () => {});
    expect(mocks.stopInstanceTasks).toHaveBeenLastCalledWith(EXPLORATION_INSTANCE_ID, expect.any(String), 'stop');
  } finally {
    resumeExplorationAfterUpdate();
    setExplorationEnabled(false);
    await queueWindowWork(async () => {});
    mocks.getAllStates.mockResolvedValue(null);
    vi.clearAllMocks();
  }
});

it('does not restart a running assist for power or UID mask changes, but still applies game settings', async () => {
  mocks.getAllStates.mockResolvedValue({ instances: { [EXPLORATION_INSTANCE_ID]: { isRunning: true } } });
  const reconcile = async () => {
    initializeExploration(true);
    await queueWindowWork(async () => {});
    expect(status()).toBe('running');
  };
  try {
    await reconcile();
    for (const caseName of ['Off', 'Display', 'System']) {
      mocks.globalOptionValues.TaskKeepAwake = { type: 'select', caseName };
      await reconcile();
    }
    for (const value of [false, true]) {
      mocks.globalOptionValues.TaskUidMask = { type: 'switch', value };
      await reconcile();
    }
    for (const caseName of ['mosaic', 'custom']) {
      mocks.globalOptionValues.TaskUidMaskStyle = { type: 'select', caseName };
      await reconcile();
    }
    mocks.globalOptionValues.TaskUidMaskColor = { type: 'input', values: { color: '#336699' } };
    await reconcile();
    expect(mocks.stopInstanceTasks).not.toHaveBeenCalled();
    expect(mocks.startTasks).toHaveBeenCalledTimes(1);

    mocks.globalOptionValues.FocusLostBehavior = { type: 'select', caseName: 'Return' };
    await reconcile();
    expect(mocks.stopInstanceTasks).toHaveBeenCalledTimes(1);
    expect(mocks.stopInstanceTasks).toHaveBeenCalledWith(EXPLORATION_INSTANCE_ID, expect.any(String), 'explorationRestart');
    expect(mocks.startTasks).toHaveBeenCalledTimes(2);
    setExplorationEnabled(false);
    await queueWindowWork(async () => {});
    expect(mocks.stopInstanceTasks).toHaveBeenLastCalledWith(EXPLORATION_INSTANCE_ID, expect.any(String), 'stop');
  } finally {
    setExplorationEnabled(false);
    await queueWindowWork(async () => {});
    mocks.getAllStates.mockResolvedValue(null);
    mocks.globalOptionValues = {};
  }
});

describe('switching to Star Orders only', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.explorationSettings = { AssistDialogue: true, AssistStarOrder: true };
    mocks.getAllStates.mockResolvedValue({ instances: { [EXPLORATION_INSTANCE_ID]: { isRunning: true } } });
  });

  afterEach(async () => {
    setExplorationEnabled(false);
    await queueWindowWork(async () => {});
    mocks.getAllStates.mockResolvedValue(null);
    mocks.explorationSettings = { AssistDialogue: true };
  });

  it('retires the agent as a config change instead of sending a manual stop report', async () => {
    initializeExploration(true);
    await queueWindowWork(async () => {});
    expect(mocks.startTasks).toHaveBeenCalledOnce();
    mocks.explorationSettings = { AssistStarOrder: true };
    initializeExploration(true);
    await queueWindowWork(async () => {});
    expect(mocks.stopInstanceTasks).toHaveBeenCalledWith(EXPLORATION_INSTANCE_ID, 'assist-run', 'explorationRestart');
    expect(explorationOwnsWindow()).toBe(false);
    expect(status()).toBe('running');
  });

  it('cancels preparation if only the reminder is left before connecting', async () => {
    mocks.beginManual.mockImplementationOnce(async () => {
      mocks.explorationSettings = { AssistStarOrder: true };
      return 'assist-run';
    });
    initializeExploration(true);
    await queueWindowWork(async () => {});
    expect(mocks.connectController).not.toHaveBeenCalled();
    expect(mocks.stopInstanceTasks).toHaveBeenCalledWith(EXPLORATION_INSTANCE_ID, 'assist-run', 'explorationRestart');
    expect(mocks.startTasks).not.toHaveBeenCalled();
    expect(explorationOwnsWindow()).toBe(false);
  });

  it('skips a stale agent start if the last agent option changes during the state query', async () => {
    mocks.getAllStates.mockImplementationOnce(async () => {
      mocks.explorationSettings = { AssistStarOrder: true };
      return { instances: {} };
    });
    initializeExploration(true);
    await queueWindowWork(async () => {});
    expect(mocks.startTasks).not.toHaveBeenCalled();
    expect(explorationOwnsWindow()).toBe(false);
    expect(explorationEnabled()).toBe(true);
  });
});

describe('resident assist suspension around update install', () => {
  beforeEach(async () => {
    // updateSuspended 是模块级状态：跨用例必须显式复位，否则后面每条都会卡在 paused。
    resumeExplorationAfterUpdate();
    useExplorationStore.setState({ enabled: false, status: 'off', error: '' });
    await Promise.resolve();
    await Promise.resolve();
    mocks.getAllStates.mockClear();
    mocks.setExplorationEnabledPreference.mockClear();
  });

  it('pauses an enabled assist without touching the persisted preference', async () => {
    initializeExploration(true);
    await vi.waitFor(() => expect(status()).toBe('waiting'));

    await expect(suspendExplorationForUpdate()).resolves.toBe(true);

    expect(status()).toBe('paused');
    expect(useExplorationStore.getState().enabled).toBe(true);
    expect(explorationEnabled()).toBe(true);
    expect(explorationOwnsWindow()).toBe(false);
    expect(mocks.setExplorationEnabledPreference).not.toHaveBeenCalled();
  });

  it('resumes the assist after the install gives the window back', async () => {
    initializeExploration(true);
    await vi.waitFor(() => expect(status()).toBe('waiting'));
    await suspendExplorationForUpdate();

    resumeExplorationAfterUpdate();

    await vi.waitFor(() => expect(status()).toBe('waiting'));
  });

  it('ignores a second resume and stays paused when nothing was suspended', async () => {
    initializeExploration(true);
    await vi.waitFor(() => expect(status()).toBe('waiting'));

    resumeExplorationAfterUpdate();
    resumeExplorationAfterUpdate();

    await Promise.resolve();
    expect(status()).toBe('waiting');
  });

  it('does not suspend when the assist switch is off', async () => {
    await expect(suspendExplorationForUpdate()).resolves.toBe(false);
    expect(status()).toBe('off');
  });

  it('lets the user switch win over a pending suspension', async () => {
    // 暂停期间关开关必须真的 stop(true) 并落到 off，不能被 updateSuspended 分支吞掉。
    initializeExploration(true);
    await vi.waitFor(() => expect(status()).toBe('waiting'));
    await suspendExplorationForUpdate();
    expect(status()).toBe('paused');

    setExplorationEnabled(false);

    await vi.waitFor(() => expect(status()).toBe('off'));
    expect(useExplorationStore.getState().enabled).toBe(false);
    expect(mocks.setExplorationEnabledPreference).toHaveBeenCalledWith(false);
  });
});

const settle = () => queueWindowWork(async () => {});

function stubMonitorWindow() {
  vi.stubGlobal('window', { setInterval, clearInterval });
}

async function resetAssist() {
  resumeExplorationAfterUpdate();
  setExplorationEnabled(false);
  await settle();
  stubMonitorWindow();
  mocks.isTauri = true;
  monitorExploration()();
  mocks.isTauri = false;
  mocks.getAllStates.mockResolvedValue(null);
  mocks.connectPreferredController.mockResolvedValue({ config: {} });
  mocks.explorationSettings = { AssistDialogue: true };
  vi.useRealTimers();
  vi.unstubAllGlobals();
}

describe('assist lifecycle', () => {
  beforeEach(async () => {
    await resetAssist();
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await resetAssist();
    vi.clearAllMocks();
  });

  it('moves enable to waiting, then disable to off, and ignores a second disable', async () => {
    setExplorationEnabled(true);
    await settle();
    expect(status()).toBe('waiting');
    expect(explorationOwnsWindow()).toBe(false);
    expect(mocks.startTasks).not.toHaveBeenCalled();

    setExplorationEnabled(false);
    await settle();
    expect(status()).toBe('off');
    expect(explorationOwnsWindow()).toBe(false);

    setExplorationEnabled(false);
    await settle();
    expect(status()).toBe('off');
    expect(explorationOwnsWindow()).toBe(false);
    expect(mocks.startTasks).not.toHaveBeenCalled();
  });

  it('starts one session on enable and does not start a second session on a second enable', async () => {
    mocks.getAllStates.mockResolvedValue({ instances: { [EXPLORATION_INSTANCE_ID]: { isRunning: true } } });
    setExplorationEnabled(true);
    await settle();
    expect(status()).toBe('running');
    expect(explorationOwnsWindow()).toBe(true);
    expect(mocks.createInstance).toHaveBeenCalledTimes(1);
    expect(mocks.beginManual).toHaveBeenCalledTimes(1);
    expect(mocks.startTasks).toHaveBeenCalledTimes(1);

    setExplorationEnabled(true);
    await settle();
    expect(status()).toBe('running');
    expect(explorationOwnsWindow()).toBe(true);
    expect(mocks.createInstance).toHaveBeenCalledTimes(1);
    expect(mocks.startTasks).toHaveBeenCalledTimes(1);

    setExplorationEnabled(false);
    await settle();
    expect(status()).toBe('off');
    expect(explorationOwnsWindow()).toBe(false);
    expect(mocks.stopInstanceTasks).toHaveBeenCalled();
  });

  it('recovers a failed start to error and destroys the leftover instance', async () => {
    mocks.getAllStates.mockResolvedValue({ instances: {} });
    mocks.startTasks.mockRejectedValueOnce(new Error('start failed'));
    setExplorationEnabled(true);
    await settle();
    expect(status()).toBe('error');
    expect(explorationEnabled()).toBe(false);
    expect(explorationOwnsWindow()).toBe(false);
    expect(mocks.destroyInstance).toHaveBeenCalledWith(EXPLORATION_INSTANCE_ID);
    expect(mocks.startTasks).toHaveBeenCalledTimes(1);
  });

  it('disables and reports when a running assist ends unexpectedly', async () => {
    mocks.getAllStates.mockResolvedValue({ instances: { [EXPLORATION_INSTANCE_ID]: { isRunning: true } } });
    initializeExploration(true);
    await settle();
    expect(status()).toBe('running');

    mocks.getAllStates.mockResolvedValue({ instances: { [EXPLORATION_INSTANCE_ID]: { isRunning: false } } });
    initializeExploration(true);
    await settle();
    expect(status()).toBe('error');
    expect(explorationEnabled()).toBe(false);
    expect(explorationOwnsWindow()).toBe(false);
  });
});

describe('assist reconnect', () => {
  beforeEach(async () => {
    await resetAssist();
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    mocks.isTauri = true;
    stubMonitorWindow();
  });

  afterEach(async () => {
    await resetAssist();
    vi.clearAllMocks();
  });

  it('retries from waiting and starts exactly one session after the backend returns', async () => {
    mocks.getAllStates.mockResolvedValue(null);
    setExplorationEnabled(true);
    await settle();
    expect(status()).toBe('waiting');
    expect(mocks.startTasks).not.toHaveBeenCalled();

    const stop = monitorExploration();
    mocks.getAllStates.mockImplementation(async () => {
      if (mocks.startTasks.mock.calls.length > 0) {
        return { instances: { [EXPLORATION_INSTANCE_ID]: { isRunning: true } } };
      }
      return { instances: {} };
    });
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(status()).toBe('running');
    expect(explorationOwnsWindow()).toBe(true);
    expect(mocks.createInstance).toHaveBeenCalledTimes(1);
    expect(mocks.beginManual).toHaveBeenCalledTimes(1);
    expect(mocks.startTasks).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.createInstance).toHaveBeenCalledTimes(1);
    expect(mocks.beginManual).toHaveBeenCalledTimes(1);
    expect(mocks.startTasks).toHaveBeenCalledTimes(1);
    stop();
  });

  it('starts exactly one session after the missing game window returns', async () => {
    mocks.getAllStates.mockImplementation(async () => {
      if (mocks.startTasks.mock.calls.length > 0) {
        return { instances: { [EXPLORATION_INSTANCE_ID]: { isRunning: true } } };
      }
      return { instances: {} };
    });
    mocks.connectPreferredController.mockResolvedValue(null);
    setExplorationEnabled(true);
    await settle();
    expect(status()).toBe('waiting');
    expect(mocks.startTasks).not.toHaveBeenCalled();

    const stop = monitorExploration();
    mocks.connectPreferredController.mockResolvedValue({ config: {} });
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(status()).toBe('running');
    expect(mocks.createInstance).toHaveBeenCalledTimes(1);
    expect(mocks.startTasks).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    await settle();
    expect(mocks.createInstance).toHaveBeenCalledTimes(1);
    expect(mocks.startTasks).toHaveBeenCalledTimes(1);
    stop();
  });

  it('does not leak a second monitor interval and can start a fresh timer after stop', async () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const first = monitorExploration();
    const second = monitorExploration();
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    first();
    second();
    const third = monitorExploration();
    expect(setIntervalSpy).toHaveBeenCalledTimes(2);
    third();
    setIntervalSpy.mockRestore();
  });

  it('does not mark a stale reconnect running after disable', async () => {
    let finishConnect: ((value: { config: object }) => void) | undefined;
    mocks.getAllStates.mockResolvedValue({ instances: {} });
    mocks.connectPreferredController.mockImplementation(() => new Promise((resolve) => {
      finishConnect = resolve;
    }));
    setExplorationEnabled(true);
    await vi.waitFor(() => expect(mocks.connectPreferredController).toHaveBeenCalled());

    setExplorationEnabled(false);
    finishConnect?.({ config: {} });
    await settle();
    expect(status()).toBe('off');
    expect(explorationOwnsWindow()).toBe(false);
    expect(mocks.startTasks).not.toHaveBeenCalled();
  });
});

describe('assist window conflicts', () => {
  beforeEach(async () => {
    await resetAssist();
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await resetAssist();
    vi.clearAllMocks();
  });

  it('blocks assist start while a daily reservation is held and resumes after release', async () => {
    mocks.getAllStates.mockResolvedValue({ instances: { [EXPLORATION_INSTANCE_ID]: { isRunning: true } } });
    const release = await reserveDailyWindow();
    setExplorationEnabled(true);
    await settle();
    expect(status()).toBe('paused');
    expect(explorationOwnsWindow()).toBe(false);
    expect(mocks.startTasks).not.toHaveBeenCalled();

    setExplorationEnabled(true);
    await settle();
    expect(mocks.startTasks).not.toHaveBeenCalled();

    release();
    setExplorationEnabled(true);
    await settle();
    expect(status()).toBe('running');
    expect(explorationOwnsWindow()).toBe(true);
    expect(mocks.startTasks).toHaveBeenCalledTimes(1);
  });

  it('keeps assist paused until the last nested daily reservation is released', async () => {
    mocks.getAllStates.mockResolvedValue({ instances: { [EXPLORATION_INSTANCE_ID]: { isRunning: true } } });
    setExplorationEnabled(true);
    await settle();
    expect(status()).toBe('running');
    expect(mocks.startTasks).toHaveBeenCalledTimes(1);

    const releaseFirst = await reserveDailyWindow();
    const releaseSecond = await reserveDailyWindow();
    expect(status()).toBe('paused');
    expect(explorationOwnsWindow()).toBe(false);

    releaseFirst();
    setExplorationEnabled(true);
    await settle();
    expect(status()).toBe('paused');
    expect(mocks.startTasks).toHaveBeenCalledTimes(1);

    releaseSecond();
    setExplorationEnabled(true);
    await settle();
    expect(status()).toBe('running');
    expect(mocks.startTasks).toHaveBeenCalledTimes(2);
  });

  it('lets user disable win over update suspend and treats a second resume as a no-op', async () => {
    mocks.getAllStates.mockResolvedValue({ instances: { [EXPLORATION_INSTANCE_ID]: { isRunning: true } } });
    setExplorationEnabled(true);
    await settle();
    expect(await suspendExplorationForUpdate()).toBe(true);
    expect(status()).toBe('paused');
    expect(explorationOwnsWindow()).toBe(false);

    setExplorationEnabled(false);
    await settle();
    resumeExplorationAfterUpdate();
    resumeExplorationAfterUpdate();
    await settle();
    expect(status()).toBe('off');
    expect(explorationEnabled()).toBe(false);
    expect(mocks.startTasks).toHaveBeenCalledTimes(1);
  });

  it('does not overlap startTasks with daily work when enable races a reservation', async () => {
    mocks.getAllStates.mockResolvedValue({ instances: { [EXPLORATION_INSTANCE_ID]: { isRunning: true } } });
    const reserved = reserveDailyWindow();
    setExplorationEnabled(true);
    const release = await reserved;
    await settle();
    expect(mocks.startTasks).not.toHaveBeenCalled();
    expect(explorationOwnsWindow()).toBe(false);
    expect(status()).toBe('paused');
    release();
  });
});
