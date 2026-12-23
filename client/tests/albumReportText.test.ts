import { afterEach, expect, it } from 'vitest';

import { setLanguage } from '@/i18n';
import { localizeAlbumReportLine } from '@/utils/albumReportText';

afterEach(() => {
  setLanguage('en-US');
});

it('shows cached album scan lines in the current client language', () => {
  setLanguage('en-US');
  expect(localizeAlbumReportLine('正在连接万象收藏…')).toBe('Connecting to the Collection Album…');
  expect(localizeAlbumReportLine('开始扫描 水生 · 已收集 12')).toBe('Scanning Fish · 12 collected');
  expect(localizeAlbumReportLine('水生 · 已缓存识别结果（读出 10 / 已收集 12 / 图鉴 12）')).toContain('Fish');
  expect(localizeAlbumReportLine('页面已切换，停止输入。')).toBe('The page changed. Input stopped.');
  expect(localizeAlbumReportLine('unknown diagnostic')).toBe('unknown diagnostic');

  setLanguage('zh-CN');
  expect(localizeAlbumReportLine('正在连接万象收藏…')).toBe('正在连接万象收藏…');

  setLanguage('vi-VN');
  expect(localizeAlbumReportLine('扫描完成，正在匹配手册。')).toBe('Quét xong. Đang khớp sổ tay.');
  expect(localizeAlbumReportLine('扫描完成，正在匹配手册。')).not.toMatch(/[\u4e00-\u9fff]/);

  setLanguage('en-US');
  expect(localizeAlbumReportLine('Hãy mở game trước.')).toBe('Open the game first.');
  expect(localizeAlbumReportLine('Đang chuẩn bị và kết nối với game...')).toBe('Preparing and connecting to the game...');
  expect(localizeAlbumReportLine('Không gửi được Đồng bộ Bộ Sưu Tập.')).toBe('Album Sync could not be submitted.');
});
