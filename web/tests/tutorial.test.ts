/**
 * tutorial.test.ts — 按页面分别触发的一次性教程（v3）纯逻辑测试（node env）。
 *
 * 覆盖：
 *  - v3 完成标记：key 形如 `osu-sound-lib.tutorial:v3:<osuId>:<page>`、
 *    无 key 时 false、mark 后 true、按 osuId 与按 page 双重隔离
 *  - 旧版 key 清理（cleanupLegacyTutorialKeys 保留当前版本、删除 v1/v2 等旧版）
 *  - 步骤表完整性：四页分组、编辑器六步与匿名身份、首页现有目标、
 *    target 为 null / 选择器 / 选择器数组（多目标步同时高亮多处）、
 *    文案提到多处内容的步骤必须用数组把多处都框选
 *
 * node 环境没有 localStorage，用内存桩顶替（tutorial.ts 在函数内惰性访问，
 * 因此先 import 再装桩也生效）。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  TUTORIAL_STEPS,
  tutorialPanelsOf,
  TUTORIAL_VERSION,
  cleanupLegacyTutorialKeys,
  isTutorialDone,
  isTutorialPage,
  markTutorialDone,
  resetTutorial,
  tutorialKey,
  type TutorialPageId,
  type TutorialStep,
} from '../src/lib/tutorial';

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
}

/** 把一步的 target 展平成选择器数组（null → []） */
function flatTargets(s: TutorialStep): string[] {
  if (s.target === null) return [];
  return Array.isArray(s.target) ? s.target : [s.target];
}

beforeEach(() => {
  (globalThis as Record<string, unknown>).localStorage = makeMemoryStorage();
});

describe('v4 完成标记（按页独立）', () => {
  it('版本升为 v4，key 形如 osu-sound-lib.tutorial:v4:<osuId>:<page>', () => {
    expect(TUTORIAL_VERSION).toBe(4);
    expect(tutorialKey(896613, 'library')).toBe('osu-sound-lib.tutorial:v4:896613:library');
    expect(tutorialKey(896613, 'editor')).toBe('osu-sound-lib.tutorial:v4:896613:editor');
    expect(tutorialKey(896613, 'profile')).toBe('osu-sound-lib.tutorial:v4:896613:profile');
  });

  it('localStorage 无该 key 时 isTutorialDone=false', () => {
    expect(isTutorialDone(123, 'library')).toBe(false);
  });

  it('markTutorialDone 后对应页 isTutorialDone=true', () => {
    markTutorialDone(123, 'library');
    expect(isTutorialDone(123, 'library')).toBe(true);
    expect(localStorage.getItem(tutorialKey(123, 'library'))).toBe('done');
  });

  it('按页隔离：library done 不影响 profile / editor', () => {
    markTutorialDone(123, 'library');
    expect(isTutorialDone(123, 'library')).toBe(true);
    expect(isTutorialDone(123, 'editor')).toBe(false);
    expect(isTutorialDone(123, 'profile')).toBe(false);
    markTutorialDone(123, 'editor');
    expect(isTutorialDone(123, 'editor')).toBe(true);
    expect(isTutorialDone(123, 'profile')).toBe(false);
  });

  it('按 osuId 隔离：标记一个用户不影响其他用户', () => {
    markTutorialDone(123, 'library');
    expect(isTutorialDone(456, 'library')).toBe(false);
  });

  it('resetTutorial 只清除对应页标记（重看教程）', () => {
    markTutorialDone(123, 'library');
    markTutorialDone(123, 'profile');
    resetTutorial(123, 'library');
    expect(isTutorialDone(123, 'library')).toBe(false);
    expect(isTutorialDone(123, 'profile')).toBe(true);
    resetTutorial(123, 'editor'); // 未标记过的页：无操作不报错
    expect(isTutorialDone(123, 'profile')).toBe(true);
  });

  it('isTutorialPage 只认 library/profile/editor', () => {
    expect(isTutorialPage('library')).toBe(true);
    expect(isTutorialPage('community')).toBe(false);
    expect(isTutorialPage('profile')).toBe(true);
    expect(isTutorialPage('editor')).toBe(true);
    expect(isTutorialPage('user')).toBe(false);
    expect(isTutorialPage('admin')).toBe(false);
  });

  it('编辑器guest与每个登录账号的完成和重看标记隔离', () => {
    expect(tutorialKey('guest', 'editor')).toBe('osu-sound-lib.tutorial:v4:guest:editor');
    markTutorialDone('guest', 'editor');
    markTutorialDone(123, 'library');
    expect(isTutorialDone('guest', 'editor')).toBe(true);
    expect(isTutorialDone(123, 'editor')).toBe(false);
    markTutorialDone(123, 'editor');
    expect(isTutorialDone(456, 'editor')).toBe(false);
    resetTutorial('guest', 'editor');
    expect(isTutorialDone('guest', 'editor')).toBe(false);
    expect(isTutorialDone(123, 'editor')).toBe(true);
    expect(isTutorialDone(123, 'library')).toBe(true);
    cleanupLegacyTutorialKeys(123);
    expect(isTutorialDone(123, 'editor')).toBe(true);
    expect(isTutorialDone(123, 'library')).toBe(true);
  });
});

describe('旧版 key 清理', () => {
  it('cleanupLegacyTutorialKeys 删除 v1/v2 等旧版 key、保留当前版本 key', () => {
    localStorage.setItem('osu-sound-lib.tutorial:v1:123', 'done');
    localStorage.setItem('osu-sound-lib.tutorial:v2:123:library', 'done');
    localStorage.setItem(tutorialKey(123, 'library'), 'done');
    localStorage.setItem('unrelated-key', 'x');
    cleanupLegacyTutorialKeys(123);
    expect(localStorage.getItem('osu-sound-lib.tutorial:v1:123')).toBeNull();
    expect(localStorage.getItem('osu-sound-lib.tutorial:v2:123:library')).toBeNull();
    expect(localStorage.getItem(tutorialKey(123, 'library'))).toBe('done');
    expect(localStorage.getItem('unrelated-key')).toBe('x');
  });
});

describe('TUTORIAL_STEPS 步骤表（按页分组）', () => {
  const pages = Object.keys(TUTORIAL_STEPS) as TutorialPageId[];

  it('恰好覆盖 library / profile / editor / workshop 四页', () => {
    expect(new Set(pages)).toEqual(new Set(['library', 'profile', 'editor', 'workshop']));
  });

  it('首页至少 8 步，个人主页保留引导，工坊至少 4 步', () => {
    expect(TUTORIAL_STEPS.library.length).toBeGreaterThanOrEqual(8);
    expect(TUTORIAL_STEPS.profile.length).toBeGreaterThanOrEqual(1);
    expect(TUTORIAL_STEPS.workshop.length).toBeGreaterThanOrEqual(4);
  });

  it('首页步骤覆盖核心 data-tour 目标并包含全局音量说明', () => {
    const targets = new Set(TUTORIAL_STEPS.library.flatMap(flatTargets));
    for (const name of [
      'category-tree', // 左侧音效库（分类树）
      'search-input', // 左侧音效库上方搜索框
      'sound-list', // 中间预览音效区
      'upload-library', // 顶栏上传入口
      'user-avatar', // 右上角头像
      'beatmap-recs', // 首页推荐谱面卡片
    ]) {
      expect(targets.has(`[data-tour="${name}"]`)).toBe(true);
    }
    expect(TUTORIAL_STEPS.library.some((s) => s.title === '全局音量' && s.desc.includes('Alt + 滚轮'))).toBe(true);
  });

  it('每步 target 为 null / data-tour或data-tour-export选择器 / 选择器数组', () => {
    for (const p of pages) {
      for (const s of TUTORIAL_STEPS[p]) {
        for (const t of flatTargets(s)) {
          expect(t).toMatch(/^\[data-tour(?:-export)?="[\w-]+"\]$/);
        }
      }
    }
  });

  it('每页内 data-tour 目标不重复（不同步不抢同一个元素；演示步围绕同一区域放不同动画，不计）', () => {
    for (const p of pages) {
      const targets = TUTORIAL_STEPS[p].filter((st) => !st.demo).flatMap(flatTargets);
      expect(new Set(targets).size).toBe(targets.length);
    }
  });

  it('每步标题与描述非空', () => {
    for (const p of pages) {
      for (const s of TUTORIAL_STEPS[p]) {
        expect(s.title.trim().length).toBeGreaterThan(0);
        expect(s.desc.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('首页首尾为无目标的居中卡片（欢迎 / 结束）', () => {
    const lib = TUTORIAL_STEPS.library;
    expect(lib[0].target).toBeNull();
    expect(lib[lib.length - 1].target).toBeNull();
  });

  it('文案提到多处的步骤用数组把多处一起框选', () => {
    // 中间预览音效区：文案同时讲列表工具栏（过滤/连续试听）与音效卡片列表
    const soundStep = TUTORIAL_STEPS.library.find((s) => s.title === '试听与下载');
    expect(soundStep).toBeDefined();
    expect(flatTargets(soundStep!)).toEqual(
      expect.arrayContaining(['[data-tour="sound-toolbar"]', '[data-tour="sound-list"]']),
    );
    // 个人资料：文案同时讲头像行、账号数据（PP/排名/准确率）与个人简介编辑
    const profileStep = TUTORIAL_STEPS.profile.find((s) => s.title === '个人资料');
    expect(profileStep).toBeDefined();
    expect(flatTargets(profileStep!)).toEqual(
      expect.arrayContaining([
        '[data-tour="profile-info"]',
        '[data-tour="profile-stats"]',
        '[data-tour="profile-bio"]',
      ]),
    );
  });

  it('个人主页教程覆盖 profile-content', () => {
    const targets = new Set(TUTORIAL_STEPS.profile.flatMap(flatTargets));
    expect(targets.has('[data-tour="profile-content"]')).toBe(true);
  });

  it('首页教程覆盖谱面推荐', () => {
    const targets = new Set(TUTORIAL_STEPS.library.flatMap(flatTargets));
    expect(targets.has('[data-tour="beatmap-recs"]')).toBe(true);
  });

  it('编辑器介绍站内导航、链接、快捷键差异、红绿线、云端书签与权限、音效组和右键快速加音效', () => {
    const editor = TUTORIAL_STEPS.editor;
    expect(editor.map((st) => st.title)).toEqual([
      '和 osu! 编辑器有哪些不同',
      '随时切换工作空间',
      '读取谱面链接',
      'Additions 快捷键改用 Alt',
      '快速添加红绿线',
      '云端书签与评论',
      '公开链接与图主权限',
      '谱面音效组',
      '本机与云端保存',
      '右键快速加音效 ① 开启',
      '右键快速加音效 ② 设好预设',
      '右键快速加音效 ③ 右键点物件',
      '右键快速加音效 ④ 右键拖框',
    ]);
    expect(editor[0].target).toBeNull();
    expect(flatTargets(editor[1])).toEqual(['[data-tour="editor-navigation"]']);
    expect(editor[1].desc).toContain('仅保留本机');
    expect(flatTargets(editor[2])).toEqual(['[data-tour="editor-link"]']);
    expect(editor[3].change).toEqual({ from: 'Ctrl + Q/W/E/R', to: 'Alt + Q/W/E/R' });
    expect(editor[5].target).toBe('[data-tour="editor-overview"]');
    expect(editor[5].desc).toContain('底部全览条');
  });

  it('只有 Ctrl → Alt 一处写快捷键，其余只讲功能、一两句话', () => {
    const editor = TUTORIAL_STEPS.editor;
    for (const st of editor) {
      if (st.change) continue;
      expect(st.desc).not.toMatch(/Shift\+|Ctrl\+[A-Z]|Space|Tab|滚轮/);
      expect(st.desc.length).toBeLessThanOrEqual(60);
    }
    expect(editor.filter((st) => st.change)).toHaveLength(1);
  });

  it('藏着的界面用演示临时调出来并高亮：「+」菜单、拖动动画、「功能」菜单', () => {
    const byDemo = Object.fromEntries(TUTORIAL_STEPS.editor.filter((st) => st.demo).map((st) => [st.demo, flatTargets(st)]));
    expect(byDemo['quick-timing']).toContain('[data-tour="editor-quick-timing"]');
    expect(byDemo['drag-sample']).toEqual(['[data-tour="editor-library"]', '[data-tour="editor-playfield"]']);
    expect(byDemo['feature-menu']).toEqual(['[data-tour="editor-menu-feature"]', '[data-tour="editor-menu-panel-feature"]']);
    expect(byDemo['right-click']).toEqual(['[data-tour="editor-playfield"]']);
    expect(byDemo['right-box']).toEqual(['[data-tour="editor-playfield"]']);
  });

  it('目标在编辑器卡片里的步骤能认出所在卡片（卡片关着时临时打开；触屏切到该标签），Alt 一步认 Hitsound', () => {
    expect(tutorialPanelsOf(['[data-tour="editor-additions"]'])).toEqual(['hitsound']);
    expect(tutorialPanelsOf(['[data-tour="editor-hitsounds"]'])).toEqual(['hitsound']);
    expect(tutorialPanelsOf(['[data-tour="editor-library"]', '[data-tour="editor-playfield"]'])).toEqual(['sounds']);
    expect(tutorialPanelsOf(['[data-tour="editor-samplefiles"]'])).toEqual(['samples']);
    expect(tutorialPanelsOf(['[data-tour="editor-link"]', '[data-tour="editor-timeline"]'])).toEqual([]);
    const alt = TUTORIAL_STEPS.editor.find((st) => st.change)!;
    expect(tutorialPanelsOf(flatTargets(alt))).toEqual(['hitsound']);
  });

  it('首页搜索不提已删除的时长筛选；个人主页覆盖推荐谱面', () => {
    const search = TUTORIAL_STEPS.library.find((st) => flatTargets(st).includes('[data-tour="search-input"]'))!;
    expect(search.desc).not.toContain('时长');
    expect(new Set(TUTORIAL_STEPS.profile.flatMap(flatTargets)).has('[data-tour="profile-recs"]')).toBe(true);
  });
});
