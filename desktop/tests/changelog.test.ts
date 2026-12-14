import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { CHANGELOG } from '@/data/changelog';
import {
  filterChangelog,
  filterVisibleChangelogEntries,
  groupChangelog,
  monthOptions,
  formatChangelogDate,
  changelogTimeLabel,
  isAdminOnlyChangelogEntry,
} from '@/lib/changelog';

describe('面向大众的完整更新记录', () => {
  it('包含项目建立初期及所有有日期的功能发展阶段，而非20条设计样例', () => {
    expect(CHANGELOG.length).toBeGreaterThan(100);
    expect(CHANGELOG.some(entry => entry.date === null && entry.title.includes('音效库'))).toBe(true);
    for (let day = 4; day <= 15; day++) expect(CHANGELOG.some(entry => entry.date === `2026-10-${String(day).padStart(2, '0')}`)).toBe(true);
    expect(CHANGELOG.some(entry => entry.items.some(item => item.includes('物件') && item.includes('刷新')))).toBe(true);
    expect(CHANGELOG.some(entry => entry.title.includes('更新日志'))).toBe(true);
  });

  it('若存在覆盖率审计文件，344条原始记录全部有去向且时区换算一致', () => {
    const auditPath = 'ui-audit/2026-10-15/changelog-release/history-coverage.json';
    if (!existsSync(auditPath)) return;
    const audit = JSON.parse(readFileSync(auditPath, 'utf8'));
    expect(audit.sourceRecords).toBe(344);
    expect(audit.records).toHaveLength(344);
    expect(audit.unreviewed).toEqual([]);
    expect(audit.publicEntries).toBe(CHANGELOG.length);
    const ids = new Set(CHANGELOG.map(entry => entry.id));
    for (const record of audit.records) {
      if (record.disposition === 'represented') for (const id of record.entries) expect(ids.has(id)).toBe(true);
      else expect(record.reason.length).toBeGreaterThan(5);
    }
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });
    const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    for (const entry of CHANGELOG) {
      const proof = audit.entries.find((item: { id: string }) => item.id === entry.id);
      expect(proof).toBeDefined();
      if (entry.date) {
        expect(date.format(new Date(proof.sourceTimestamp))).toBe(entry.date);
        expect(time.format(new Date(proof.sourceTimestamp))).toBe(entry.time);
      }
    }
  });

  it('唯一标识、日期和时刻明确，未知时刻不编造；早期记录不冒充上线时刻', () => {
    expect(new Set(CHANGELOG.map(entry => entry.id)).size).toBe(CHANGELOG.length);
    for (const entry of CHANGELOG) {
      expect(entry.title.length).toBeGreaterThan(2);
      expect(entry.items.length).toBeGreaterThan(0);
      expect(['feature', 'improvement', 'fix']).toContain(entry.kind);
      if (entry.date !== null) expect(entry.date).toMatch(/^2026-\d{2}-\d{2}$/);
      if (entry.time !== null) expect(entry.time).toMatch(/^\d{2}:\d{2}:\d{2}$/);
      if (entry.timeSource === 'unknown') expect(entry.time).toBeNull();
      if (entry.date === null) expect(entry.timeSource).toBe('unknown');
      if (entry.timeSource === 'record') expect(changelogTimeLabel(entry)).toContain('记录时间');
    }
  });

  it('按北京时间排序，保留四角选区上线时刻，新发布功能独立记载不改写旧历史', () => {
    const corners = CHANGELOG.find(entry => entry.id === 'selection-corners')!;
    expect(corners).toMatchObject({ date: '2026-10-15', time: '01:05:22', timeSource: 'release' });
    const oldSnaps = CHANGELOG.filter(entry => entry.date !== null && entry.date < '2026-10-17' && /重叠吸附|胶囊跟随拖动|按下即固定起点/.test(entry.title));
    expect(oldSnaps).toEqual([]);
    for (const id of ['editor-object-overlap-snap', 'editor-quarter-turn-shortcuts', 'editor-transform-capsule-follow']) {
      expect(CHANGELOG.find(entry => entry.id === id)).toMatchObject({ date: '2026-10-17', timeSource: 'record', areas: ['编辑器'] });
    }
    const dated = CHANGELOG.filter(entry => entry.date !== null).map(entry => `${entry.date} ${entry.time ?? ''}`);
    expect(dated).toEqual([...dated].sort().reverse());
    expect(CHANGELOG.at(-1)?.date).toBeNull();
  });

  it('时间拖动与最近谱面保留分别记录，明确仅保留本机不上云与滑条尾保持折返', () => {
    const drag = CHANGELOG.find(entry => entry.id === 'timeline-object-time-drag')!;
    const keep = CHANGELOG.find(entry => entry.id === 'editor-remember-last-map')!;
    expect(drag).toMatchObject({ date: '2026-10-17', timeSource: 'record', areas: ['编辑器'] });
    expect(drag.items.join(' ')).toContain('节奏细分');
    expect(drag.items.join(' ')).toContain('尾节点仍用于调整折返');
    expect(keep).toMatchObject({ date: '2026-10-17', timeSource: 'record', areas: ['编辑器'] });
    for (const word of ['仅保留本机', '仍显示未保存', '不会自动上传云端', '暂存失败']) expect(keep.items.join(' ')).toContain(word);
  });

  it('前一轮时间轴记录保留当时中点规则，不悄悄改写历史', () => {
    const entry = CHANGELOG.find(item => item.id === 'timeline-playback-box')!;
    expect(entry).toBeDefined();
    const text = entry.items.join(' ');
    for (const word of ['持续延长', '不用等松手', '鼠标停住', '中点', 'Ctrl', '松手才应用音效']) expect(text).toContain(word);
    expect(entry.timeSource).toBe('record');
  });

  it('最新更正单独记录外缘接触即选，不再等中心', () => {
    const entry = CHANGELOG.find(item => item.id === 'timeline-edge-contact')!;
    expect(entry).toBeDefined();
    expect(entry.items.join(' ')).toContain('不再等中心');
    expect(entry.items.join(' ')).toContain('外缘');
  });

  it('公众内容不带内部实现术语、私有路径、提交号、管理后台更新或管理账号信息', () => {
    const publicEntries = filterVisibleChangelogEntries(CHANGELOG, false);
    const content = publicEntries.map(entry => [entry.title, ...entry.items, ...entry.areas].join(' ')).join('\n');
    expect(content).not.toMatch(/IndexedDB|\bWorker\b|SHA-?256|\bD1\b|\bR2\b|\bCSP\b|revision|原子|哈希|lookahead|\bAPI\b|\bOAuth\b|ui-audit|wrangler|3045895|[a-f0-9]{40}/i);
    expect(content).not.toMatch(/管理后台|后台分区|后台页面|后台筛选|后台维护|管理页面|网站管理/);
    expect(publicEntries).toHaveLength(CHANGELOG.length);
    expect(CHANGELOG.some(e => e.id === 'admin-page-addresses' || e.id === 'maintenance-restore-account-check')).toBe(false);
    expect(CHANGELOG.every(e => !isAdminOnlyChangelogEntry(e))).toBe(true);
    for (const entry of CHANGELOG) {
      const keys = Object.keys(entry).filter((k) => k !== 'visibility').sort();
      expect(keys).toEqual(['areas', 'date', 'id', 'items', 'kind', 'time', 'timeSource', 'title'].sort());
      if (entry.visibility !== undefined) {
        expect(['public', 'admin']).toContain(entry.visibility);
      }
    }
  });

  it('已删除的早期功能仍有对应历史，较新条目清楚记录调整', () => {
    expect(CHANGELOG.some(entry => entry.items.some(item => /连续试听|连续播放/.test(item)))).toBe(true);
    expect(CHANGELOG.some(entry => entry.title.includes('取消首页') || entry.items.some(item => item.includes('取消') && item.includes('对比')))).toBe(true);
    expect(CHANGELOG.some(entry => entry.title.includes('云端保存'))).toBe(true);
    expect(CHANGELOG.some(entry => entry.title.includes('发送'))).toBe(true);
  });
});

describe('日志查找、分组与历史导航', () => {
  it('按具体功能查找，完整历史中未显示的旧内容也能被找到', () => {
    const found = filterChangelog(CHANGELOG, { query: '书签', kind: 'all', month: 'all' });
    expect(found.length).toBeGreaterThan(0);
    expect(found.every(entry => [entry.title, ...entry.items, ...entry.areas].join('').toLowerCase().includes('书签'))).toBe(true);
    expect(filterChangelog(CHANGELOG, { query: '不存在的随机功能xyz', kind: 'all', month: 'all' })).toEqual([]);
  });

  it('类型／月份／关键词组合筛选，初期记录可独立查看', () => {
    const early = filterChangelog(CHANGELOG, { query: '', kind: 'all', month: 'early' });
    expect(early.length).toBeGreaterThan(0);
    expect(early.every(entry => entry.date === null)).toBe(true);
    const fixes = filterChangelog(CHANGELOG, { query: '', kind: 'fix', month: '2026-10' });
    expect(fixes.length).toBeGreaterThan(0);
    expect(fixes.every(entry => entry.kind === 'fix' && entry.date?.startsWith('2026-10'))).toBe(true);
  });

  it('一天内保留多个具体时刻，未知日期独立分组，月份选项含项目初期', () => {
    const groups = groupChangelog(CHANGELOG);
    expect(groups.find(group => group.date === '2026-10-08')!.entries.length).toBeGreaterThan(10);
    expect(groups.at(-1)?.date).toBeNull();
    expect(groups.at(-1)?.id).toBe('early');
    expect(monthOptions(CHANGELOG)).toContainEqual({ value: 'early', label: '项目初期' });
  });

  it('日期格式不受浏览器时区影响，未知时间明确标注', () => {
    expect(formatChangelogDate('2026-10-15')).toBe('2026年10月15日');
    expect(formatChangelogDate(null)).toBe('项目建立初期');
    expect(changelogTimeLabel({ time: null, timeSource: 'unknown' })).toBe('时间未记录');
    expect(changelogTimeLabel({ time: '14:16:32', timeSource: 'release' })).toBe('14:16:32');
  });
});
