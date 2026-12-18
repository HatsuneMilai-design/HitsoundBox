import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  TUTORIAL_READY_ANCHOR,
  TUTORIAL_STEPS,
  TUTORIAL_VERSION,
  canShowTutorial,
  cleanupLegacyTutorialKeys,
  isTutorialDone,
  isTutorialPage,
  markTutorialDone,
  resetTutorial,
  tutorialKey,
  tutorialPanelsOf,
  type TutorialPageId,
  type TutorialStep,
} from '@/lib/tutorial';
import { PAGE_HELP_CONTENT, resolveHelpView, type PageHelpView } from '@/lib/pageHelp';
import { EDITOR_HELP, splitCombo } from '@/editor/helpContent';
import { ShortcutManager } from '@/editor/input/shortcutManager';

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

function flatTargets(step: TutorialStep): string[] {
  if (step.target === null) return [];
  return Array.isArray(step.target) ? step.target : [step.target];
}

function extractTourNames(selector: string): string[] {
  const names: string[] = [];
  for (const m of selector.matchAll(/\[data-tour="([\w-]+)"\]/g)) {
    names.push(m[1]);
  }
  return names;
}

function collectActiveDesktopTourAnchors(): Set<string> {
  const srcRoot = path.resolve(process.cwd(), 'src');
  const hiddenWebOnlyFiles = new Set([
    path.normalize('components/TopBar.tsx'),
    path.normalize('editor/ui/EditorAppNavigation.tsx'),
  ]);
  const anchors = new Set<string>();

  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.name.endsWith('.tsx')) continue;
      const rel = path.normalize(path.relative(srcRoot, full));
      if (hiddenWebOnlyFiles.has(rel)) continue;
      const content = fs.readFileSync(full, 'utf8');
      for (const m of content.matchAll(/data-tour="([\w-]+)"/g)) {
        anchors.add(m[1]);
      }
      for (const m of content.matchAll(/'data-tour':\s*'([\w-]+)'/g)) {
        anchors.add(m[1]);
      }
      // Dynamic data-tour expressions used in active desktop components
      if (rel === path.normalize('editor/EditorMenuBar.tsx')) {
        for (const id of ['file', 'edit', 'difficulty', 'view', 'feature']) {
          anchors.add(id === 'file' ? 'editor-file' : `editor-menu-${id}`);
          anchors.add(`editor-menu-panel-${id}`);
        }
      }
      if (rel === path.normalize('editor/QuickTimingAdd.tsx')) {
        anchors.add('editor-quick-timing');
      }
      if (rel === path.normalize('desktop/Sidebar.tsx')) {
        anchors.add('sidebar-help');
      }
    }
  };

  walk(srcRoot);
  return anchors;
}

beforeEach(() => {
  (globalThis as Record<string, unknown>).localStorage = makeMemoryStorage();
});

describe('desktop client tutorial model (v5)', () => {
  const pages = Object.keys(TUTORIAL_STEPS) as TutorialPageId[];

  it('uses v5 keys, isolates per page/identity, and cleans up legacy v1-v4 keys', () => {
    expect(TUTORIAL_VERSION).toBe(5);
    expect(tutorialKey(1001, 'beatmaps')).toBe('osu-sound-lib.tutorial:v5:1001:beatmaps');
    expect(tutorialKey('guest', 'library')).toBe('osu-sound-lib.tutorial:v5:guest:library');

    localStorage.setItem('osu-sound-lib.tutorial:v4:1001:library', 'done');
    localStorage.setItem('osu-sound-lib.tutorial:v4:guest:editor', 'done');
    markTutorialDone('guest', 'library');
    markTutorialDone(1001, 'beatmaps');
    expect(isTutorialDone('guest', 'library')).toBe(true);
    expect(isTutorialDone(1001, 'library')).toBe(false);
    expect(isTutorialDone(1001, 'beatmaps')).toBe(true);

    cleanupLegacyTutorialKeys(null);
    expect(localStorage.getItem('osu-sound-lib.tutorial:v4:1001:library')).toBeNull();
    expect(localStorage.getItem('osu-sound-lib.tutorial:v4:guest:editor')).toBeNull();
    expect(isTutorialDone('guest', 'library')).toBe(true);
    expect(isTutorialDone(1001, 'beatmaps')).toBe(true);

    resetTutorial('guest', 'library');
    expect(isTutorialDone('guest', 'library')).toBe(false);
    expect(isTutorialDone(1001, 'beatmaps')).toBe(true);
  });

  it('covers library, editor, workshop, beatmaps and profile with accurate guest gating', () => {
    expect(new Set(pages)).toEqual(new Set(['library', 'editor', 'workshop', 'beatmaps', 'profile']));

    for (const p of ['library', 'editor', 'workshop', 'beatmaps'] as const) {
      expect(isTutorialPage(p)).toBe(true);
      expect(canShowTutorial(p, null)).toBe(true);
      expect(canShowTutorial(p, 42)).toBe(true);
    }

    expect(isTutorialPage('profile')).toBe(true);
    expect(canShowTutorial('profile', null)).toBe(false);
    expect(canShowTutorial('profile', 42)).toBe(true);

    for (const nonTour of ['user', 'admin', 'changelog', 'settings', 'community']) {
      expect(isTutorialPage(nonTour)).toBe(false);
      expect(canShowTutorial(nonTour, 42)).toBe(false);
    }
  });

  it('references ONLY real active desktop DOM data-tour anchors and zero hidden web-only targets', () => {
    const activeAnchors = collectActiveDesktopTourAnchors();
    const removedWebOnlyAnchors = ['volume', 'upload-library', 'user-avatar', 'editor-navigation'];

    for (const page of pages) {
      for (const anchor of extractTourNames(TUTORIAL_READY_ANCHOR[page])) {
        expect(activeAnchors.has(anchor), `ready anchor ${page}:${anchor} must exist`).toBe(true);
      }

      const nonDemoTargets = TUTORIAL_STEPS[page].filter((s) => !s.demo).flatMap(flatTargets);
      expect(new Set(nonDemoTargets).size, `duplicate non-demo target on ${page}`).toBe(nonDemoTargets.length);

      for (const step of TUTORIAL_STEPS[page]) {
        expect(step.title.trim().length).toBeGreaterThan(0);
        expect(step.desc.trim().length).toBeGreaterThan(0);
        for (const selector of flatTargets(step)) {
          expect(selector).toMatch(/^\[data-tour="[\w-]+"\]$/);
          for (const name of extractTourNames(selector)) {
            expect(removedWebOnlyAnchors).not.toContain(name);
            expect(
              activeAnchors.has(name),
              `tutorial step "${page} / ${step.title}" targets missing anchor "${name}"`,
            ).toBe(true);
          }
        }
      }
    }
  });

  it('maps editor panel tour anchors to panels cleanly', () => {
    expect(tutorialPanelsOf(['[data-tour="editor-additions"]'])).toEqual(['hitsound']);
    expect(tutorialPanelsOf(['[data-tour="editor-hitsounds"]'])).toEqual(['hitsound']);
    expect(tutorialPanelsOf(['[data-tour="editor-library"]', '[data-tour="editor-playfield"]'])).toEqual(['sounds']);
    expect(tutorialPanelsOf(['[data-tour="editor-samplefiles"]'])).toEqual(['samples']);
    expect(tutorialPanelsOf(['[data-tour="sidebar-modules"]'])).toEqual([]);
  });
});

describe('desktop client contextual help & editor help', () => {
  const allNonEditorViews: PageHelpView[] = [
    'library',
    'beatmaps',
    'workshop',
    'profile',
    'user',
    'changelog',
    'settings',
    'admin',
    'modqueue',
  ];

  it('maps own public user profile view to profile help while preserving others', () => {
    expect(resolveHelpView('user', 1001, 1001)).toBe('profile');
    expect(resolveHelpView('user', 2002, 1001)).toBe('user');
    expect(resolveHelpView('user', 1001, null)).toBe('user');
    expect(resolveHelpView('beatmaps', null, 1001)).toBe('beatmaps');
    expect(resolveHelpView('settings', null, null)).toBe('settings');
  });

  it('covers every non-editor desktop page with structured groups and non-empty items', () => {
    expect(new Set(Object.keys(PAGE_HELP_CONTENT))).toEqual(new Set(allNonEditorViews));
    for (const view of allNonEditorViews) {
      const entry = PAGE_HELP_CONTENT[view];
      expect(entry.title.trim().length).toBeGreaterThan(0);
      expect(entry.intro.trim().length).toBeGreaterThan(0);
      expect(entry.sections.length).toBeGreaterThanOrEqual(2);
      for (const sec of entry.sections) {
        expect(sec.items.length).toBeGreaterThan(0);
        for (const item of sec.items) {
          expect(!!item.keys !== !!item.term).toBe(true);
          expect(item.desc.trim().length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('Ctrl+S 只保存到本机，云端需要另按 Ctrl+Alt+S', () => {
    const files = EDITOR_HELP.find(section => section.id === 'files')!;
    const save = files.items.find(item => item.keys?.includes('Ctrl+S'))!;
    expect(save.desc).toContain('只保存到本机');
    expect(save.desc).toContain('Ctrl+Alt+S');
    expect(save.desc).not.toContain('同时存到云端');
  });

  it('keeps EDITOR_HELP structured, preserves splitCombo, and avoids removed web-only wording', () => {
    expect(splitCombo('Ctrl+Shift+←')).toEqual(['Ctrl', 'Shift', '←']);
    for (const sec of EDITOR_HELP) {
      expect(sec.items.length).toBeGreaterThan(0);
      for (const item of sec.items) {
        expect(!!item.keys !== !!item.term, `${sec.id}: ${item.desc}`).toBe(true);
        expect(item.desc.trim().length).toBeGreaterThan(0);
      }
    }

    const editorText = EDITOR_HELP.flatMap((s) => [
      s.title,
      s.intro ?? '',
      ...s.items.flatMap((i) => [i.term ?? '', ...(i.keys ?? []), i.desc]),
    ]).join('\n');

    const pageHelpText = allNonEditorViews
      .flatMap((v) => {
        const entry = PAGE_HELP_CONTENT[v];
        return [
          entry.title,
          entry.intro,
          ...entry.sections.flatMap((s) => [
            s.title,
            s.intro ?? '',
            ...s.items.flatMap((i) => [i.term ?? '', ...(i.keys ?? []), i.desc]),
          ]),
        ];
      })
      .join('\n');

    const tutorialText = Object.values(TUTORIAL_STEPS)
      .flatMap((steps) => steps.flatMap((s) => [s.title, s.desc]))
      .join('\n');

    const combined = `${editorText}\n${pageHelpText}\n${tutorialText}`;

    for (const obsolete of [
      '云端书签',
      '公开链接与图主权限',
      '顶栏音量条',
      '顶栏「上传音效库」',
      '右上角头像',
      '右下角「?」',
      '帮助 → 快捷键面板',
      '帮助 → 更新日志',
      'Firefox / Safari',
      '浏览器鼠标手势',
      '本浏览器',
      '左上角 HitsoundBox',
    ]) {
      expect(combined, `obsolete web-only wording found: ${obsolete}`).not.toContain(obsolete);
    }

    // Preserve historical editor terminology invariant (文件 instead of 工程)
    expect(editorText).not.toContain('工程');

    // Verify key desktop-native capabilities are documented
    expect(editorText).toContain('osu! 本地皮肤');
    expect(editorText).toContain('F11');
    expect(editorText).toContain('本地谱面库');
    expect(editorText).toContain('Ctrl+Q/W/E/R');
    expect(editorText).not.toContain('Alt+Q/W/E/R');
    expect(tutorialText).not.toContain('Additions 快捷键改用 Alt');
    expect(pageHelpText).toContain('本地谱面库');
    expect(pageHelpText).toContain('settings.json');
  });

  it('uses Ctrl+Q/W/E/R for desktop Additions shortcuts and reveals footer for overview tour', () => {
    const manager = new ShortcutManager();
    for (const [id, key] of [
      ['addition-bank-auto', 'q'],
      ['addition-bank-normal', 'w'],
      ['addition-bank-soft', 'e'],
      ['addition-bank-drum', 'r'],
    ] as const) {
      expect(manager.getBindings(id)).toEqual([{ key, ctrl: true }]);
    }

    const overviewStep = TUTORIAL_STEPS.editor.find((s) => s.target === '[data-tour="editor-overview"]');
    expect(overviewStep?.demo).toBe('footer-reveal');
  });
});
