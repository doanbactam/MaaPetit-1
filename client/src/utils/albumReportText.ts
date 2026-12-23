import i18n, { getSupportedLanguages } from '@/i18n';

const TAB_KEYS: Record<string, string> = {
  水生: 'fish',
  陆地: 'land',
  海岸: 'star',
  作物: 'crop',
  花: 'flower',
  菜肴: 'dishes',
  起居: 'furniture-living',
  功能家具: 'furniture-functional',
  硬装: 'furniture-interior',
  装饰物: 'furniture-decor',
  绿植: 'furniture-plants',
  户外布设: 'furniture-outdoor',
  其他: 'furniture-other',
  连体装: 'clothing-one-pieces',
  上装: 'clothing-tops',
  下装: 'clothing-bottoms',
  袜子: 'clothing-socks',
  鞋子: 'clothing-shoes',
  饰品: 'clothing-accessories',
  头发: 'clothing-hair',
  眉毛: 'clothing-brows',
  眼睛: 'clothing-eyes',
  工具: 'clothing-tools',
  生物: 'sectionCreature',
  植物: 'sectionPlant',
  家具: 'sectionFurniture',
  服饰: 'sectionClothing',
};

function tabName(title: string): string {
  const key = TAB_KEYS[title];
  return key ? i18n.t(`album.${key}`) : title;
}

function sectionWord(word: string): string {
  if (word === '万象收藏') return i18n.t('album.report.home');
  if (word === '杂物') return i18n.t('album.report.misc');
  if (word === '套组') return i18n.t('album.report.furnitureSets');
  if (word === '套装') return i18n.t('album.report.clothingSets');
  return tabName(word);
}

type Rule = {
  pattern: RegExp;
  render: (match: RegExpMatchArray) => string;
};

const RULES: Rule[] = [
  { pattern: /^正在连接万象收藏…$/, render: () => i18n.t('album.report.connecting') },
  { pattern: /^当前位于图鉴子页，正在返回万象收藏首页…$/, render: () => i18n.t('album.report.returningHome') },
  { pattern: /^检测到持续滚动，已自动降低速度。$/, render: () => i18n.t('album.report.slowed') },
  { pattern: /^扫描完成，正在匹配手册。$/, render: () => i18n.t('album.report.matching') },
  { pattern: /^图鉴同步已停止。$/, render: () => i18n.t('album.report.stopped') },
  { pattern: /^请在游戏中打开万象收藏首页，保持默认分组。$/, render: () => i18n.t('album.report.openHome') },
  { pattern: /^还没有打开万象收藏的分类。$/, render: () => i18n.t('album.report.noSection') },
  { pattern: /^扫描期间游戏窗口尺寸发生变化，请保持窗口大小稳定后重试。$/, render: () => i18n.t('album.report.windowResized') },
  { pattern: /^画面重叠不足，请降低拖动速度并保持默认分组。$/, render: () => i18n.t('album.report.overlap') },
  { pattern: /^未找到图鉴分组，请使用默认分组并展开列表。$/, render: () => i18n.t('album.report.noGroups') },
  { pattern: /^未能返回万象收藏首页，请检查游戏画面状态。$/, render: () => i18n.t('album.report.homeFailed') },
  { pattern: /^拖动失败，请确认游戏窗口在前台。$/, render: () => i18n.t('album.report.dragFailed') },
  { pattern: /^点击失败，请确认游戏窗口在前台。$/, render: () => i18n.t('album.report.clickFailed') },
  { pattern: /^未捕获到有效图鉴画面。$/, render: () => i18n.t('album.report.noFrame') },
  { pattern: /^图鉴同步禁止跨线程访问 Agent，请重新开始同步。$/, render: () => i18n.t('album.report.crossThread') },
  { pattern: /^未识别到图鉴标题或进度，请确认游戏使用简体中文。$/, render: () => i18n.t('album.report.noTitle') },
  { pattern: /^未找到列表边界。$/, render: () => i18n.t('album.report.noBoundary') },
  { pattern: /^请至少选择一个生物分类。$/, render: () => i18n.t('album.report.needCreatureTab') },
  { pattern: /^图鉴同步缺少有效的会话编号。$/, render: () => i18n.t('album.report.needSession') },
  { pattern: /^请至少选择一个万象收藏分类。$/, render: () => i18n.t('album.report.needSection') },
  { pattern: /^页面已切换，停止输入。$/, render: () => i18n.t('album.report.pageChanged') },
  {
    pattern: /^(.+) · 已截取 (\d+) 屏，正在识别$/,
    render: (match) => i18n.t('album.report.captured', { tab: tabName(match[1]), pages: match[2] }),
  },
  {
    pattern: /^(.+) · 已截取 (\d+) 屏，正在拼接$/,
    render: (match) => i18n.t('album.report.stitched', { tab: tabName(match[1]), pages: match[2] }),
  },
  {
    pattern: /^(.+) · 正在识别 (\d+)\/(\d+)$/,
    render: (match) => i18n.t('album.report.reading', { tab: tabName(match[1]), index: match[2], total: match[3] }),
  },
  {
    pattern: /^(.+) · (回到顶部|下滑) (\d+)$/,
    render: (match) => i18n.t(match[2] === '回到顶部' ? 'album.report.scrollTop' : 'album.report.scrollDown', {
      tab: tabName(match[1]),
      step: match[3],
    }),
  },
  {
    pattern: /^「(.+)」未找到列表边界。$/,
    render: (match) => i18n.t('album.report.noEdge', { tab: tabName(match[1]) }),
  },
  {
    pattern: /^有分类没有同步，本地进度不变：(.+)。可以再同步一次。$/,
    render: (match) => i18n.t('album.report.partial', {
      tabs: match[1].split('、').map(tabName).join(i18n.t('album.report.listSeparator')),
    }),
  },
  {
    pattern: /^(.+) · 游戏与本地均为 (\d+)，跳过滚动扫描$/,
    render: (match) => i18n.t('album.report.skippedSame', { tab: tabName(match[1]), count: Number(match[2]) }),
  },
  {
    pattern: /^(.+) · 标题里的收集数量认不清（(.*)），跳过，本地进度不变$/,
    render: (match) => i18n.t('album.report.unclearCount', { tab: tabName(match[1]), text: match[2] }),
  },
  {
    pattern: /^(.+) · 当前未收集，已跳过滚动。$/,
    render: (match) => i18n.t('album.report.noneCollected', { tab: tabName(match[1]) }),
  },
  {
    pattern: /^开始扫描 (.+) · 已收集 (\d+)$/,
    render: (match) => i18n.t('album.report.scanning', { tab: tabName(match[1]), count: Number(match[2]) }),
  },
  {
    pattern: /^(.+) · 认出 (\d+) 件已收集，标题写着 (\d+) 件，这一栏没有采用，请重新同步$/,
    render: (match) => i18n.t('album.report.overcounted', { tab: tabName(match[1]), named: match[2], count: Number(match[3]) }),
  },
  {
    pattern: /^(.+) · 已缓存识别结果（读出 (\d+) \/ 已收集 (\d+) \/ 图鉴 (\d+)）(?:。列表里数到 (\d+) 件，标题写着 (\d+) 件)?$/,
    render: (match) => {
      const summary = i18n.t('album.report.cached', {
        tab: tabName(match[1]),
        read: match[2],
        collected: match[3],
        total: match[4],
      });
      if (!match[5]) return summary;
      return summary + i18n.t('album.report.seenMismatch', { seen: match[5], total: match[6] });
    },
  },
  {
    pattern: /^(.+) · 已缓存识别结果（非空 (\d+) \/ 名牌 (\d+) \/ 图鉴 (\d+)）$/,
    render: (match) => i18n.t('album.report.cachedLegacy', {
      tab: tabName(match[1]),
      read: match[2],
      collected: match[3],
      total: match[4],
    }),
  },
  {
    pattern: /^未识别到(.+)，请确认游戏使用简体中文并保持在万象收藏界面。$/,
    render: (match) => i18n.t('album.report.unrecognized', { name: sectionWord(match[1]) }),
  },
  {
    pattern: /^无法进入(.+)$/,
    render: (match) => i18n.t('album.report.cannotEnter', { name: sectionWord(match[1]) }),
  },
  {
    pattern: /^未识别到(.+)$/,
    render: (match) => i18n.t('album.report.unrecognized', { name: sectionWord(match[1]) }),
  },
];

const CLIENT_KEYS = [
  'album.connecting',
  'album.cancelled',
  'album.stopped',
  'album.failed',
  'album.skippedAll',
  'album.noCache',
  'album.dishRecordUnavailable',
  'album.empty',
  'album.invalid',
  'album.driftCancelled',
  'album.memoryFailed',
  'common.taskNeedResources',
  'common.taskStateUnavailable',
  'common.taskNeedGame',
  'common.taskConnectFailed',
] as const;

const LABEL_KEYS = [
  'common.taskStopped',
  'common.taskDesktopOnly',
  'common.taskWaitBusy',
  'common.taskUnlockDesktop',
  'common.taskResourceFailed',
  'common.taskStillStopping',
  'common.taskSubmitFailed',
  'common.taskIncomplete',
  'common.taskDone',
] as const;

const COUNT_KEYS = [
  ['album.recalled', 'count'],
  ['album.pendingOverwriteToast', 'removed'],
  ['album.driftRefreshed', 'removed'],
] as const;

function translateKnownClientLine(line: string): string | null {
  for (const lang of getSupportedLanguages()) {
    const t = i18n.getFixedT(lang);
    for (const key of CLIENT_KEYS) {
      if (line === t(key)) return i18n.t(key);
    }
    const label = t('album.task');
    for (const key of LABEL_KEYS) {
      if (line === t(key, { label })) return i18n.t(key, { label: i18n.t('album.task') });
    }
    for (const [key, field] of COUNT_KEYS) {
      const sample = t(key, { [field]: 1 });
      const marker = sample.replace('1', '\u0000');
      const [prefix, suffix = ''] = marker.split('\u0000');
      if (!line.startsWith(prefix) || !line.endsWith(suffix)) continue;
      const raw = line.slice(prefix.length, line.length - suffix.length);
      if (!/^\d+$/.test(raw)) continue;
      return i18n.t(key, { [field]: Number(raw) });
    }
  }
  return null;
}

/** Show a cached album scan line in the current client language. Unknown lines stay as written. */
export function localizeAlbumReportLine(line: string): string {
  const client = translateKnownClientLine(line);
  if (client) return client;
  if (i18n.language === 'zh-CN') return line;
  for (const rule of RULES) {
    const match = line.match(rule.pattern);
    if (match) return rule.render(match);
  }
  return line;
}

export function localizeAlbumReportLines(lines: string[]): string[] {
  return lines.map(localizeAlbumReportLine);
}
