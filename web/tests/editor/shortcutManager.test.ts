// Shortcut Manager（Sound Editor Phase 6，§十二-十七）：动作注册表 / 绑定模型 /
// 冲突检测 / localStorage 持久化 / formatBinding / 搜索过滤 / DOM 薄封装。
// 默认键位回归语义迁移自原 shortcuts.test.ts，差异点：
// - Space 现映射 toggle-play（原断言 null）；Shift+/（?）开快捷键面板（新增）。
// - 修饰键严格匹配：旧「多按 Shift 也命中」的宽松分支（如 Ctrl+Shift+S → save、
//   Ctrl+Shift+Y → redo、Shift+Delete → delete）不再触发；显式多绑定
//   （Ctrl+Shift+Z = redo、Delete+Backspace = delete）不受影响。

import { describe, expect, it, vi } from 'vitest';
import {
  attachEditorShortcuts,
  isTypingTarget,
  bindingFromEvent,
  bindingSignature,
  filterShortcutActions,
  formatBinding,
  formatBindingGroup,
  formatBindings,
  loadOverrides,
  normalizeBindingKey,
  SHORTCUT_ACTIONS,
  SHORTCUT_CATEGORY_ORDER,
  SHORTCUTS_STORAGE_KEY,
  ShortcutManager,
  saveOverrides,
  type ShortcutBinding,
} from '@/editor/input/shortcutManager';

function key(key: string, mods: { ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean; code?: string } = {}) {
  return {
    key,
    ctrlKey: mods.ctrl ?? false,
    metaKey: mods.meta ?? false,
    shiftKey: mods.shift ?? false,
    altKey: mods.alt ?? false,
    code: mods.code,
  };
}

function fakeStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    dump: () => Object.fromEntries(map),
  };
}

const EXPECTED_ACTION_IDS = [
  'toggle-play',
  'toggle-whistle',
  'toggle-finish',
  'toggle-clap',
  'bank-auto',
  'bank-normal',
  'bank-soft',
  'bank-drum',
  'addition-bank-auto',
  'addition-bank-normal',
  'addition-bank-soft',
  'addition-bank-drum',
  'sample-point-prev',
  'sample-point-next',
  'copy-hitsound',
  'paste-hitsound',
  'undo',
  'redo',
  'save',
  'save-cloud',
  'select-all',
  'copy',
  'cut',
  'paste',
  'duplicate',
  'delete',
  'cancel',
  'tool-select',
  'tool-circle',
  'tool-slider',
  'tool-spinner',
  'new-combo',
  'cycle-grid-spacing',
  'toggle-position-grid',
  'toggle-distance-snap',
  'open-shortcuts',
  'open-difficulty',
  'toggle-timing-panel',
  'node-next',
  'node-prev',
  'stop-playback',
  'jump-first-object',
  'jump-last-object',
  'bookmark-add',
  'bookmark-remove',
  'bookmark-prev',
  'bookmark-next',
  'live-pen',
  'live-chat',
  // 选区变换（2026-10-14，对齐 ppy stable 作曲菜单）
  'reverse-selection',
  'flip-horizontal',
  'flip-vertical',
  'rotate-cw90',
  'rotate-ccw90',
  'rotate-popover',
  'scale-popover',
];

describe('动作注册表', () => {
  it('覆盖全部既有动作 + 新增 toggle-play / open-shortcuts（无遗漏、无重复）', () => {
    const ids = SHORTCUT_ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...EXPECTED_ACTION_IDS].sort());
  });

  it('每个动作有非空 label、合法 category 与至少一个默认绑定', () => {
    for (const a of SHORTCUT_ACTIONS) {
      expect(a.label.length).toBeGreaterThan(0);
      expect(SHORTCUT_CATEGORY_ORDER).toContain(a.category);
      expect(a.defaults.length).toBeGreaterThan(0);
    }
  });

  it('默认绑定两两无冲突（同一 signature 不属于两个动作）', () => {
    const seen = new Map<string, string>();
    for (const a of SHORTCUT_ACTIONS) {
      for (const b of a.defaults) {
        const sig = bindingSignature(b);
        expect(seen.get(sig), `${sig} 同时属于 ${seen.get(sig)} 与 ${a.id}`).toBeUndefined();
        seen.set(sig, a.id);
      }
    }
  });

  it('默认键位回归表（与收缩后现状一致 + Space / Shift+/ 新增）', () => {
    const m = new ShortcutManager();
    const expectDefault = (id: string, bindings: ShortcutBinding[]) => {
      expect(m.getBindings(id)).toEqual(bindings);
      expect(m.isCustomized(id)).toBe(false);
    };
    expectDefault('toggle-play', [{ key: 'Space' }, { key: 'c' }]);
    expectDefault('stop-playback', [{ key: 'x' }]);
    expectDefault('jump-first-object', [{ key: 'z' }]);
    expectDefault('jump-last-object', [{ key: 'v' }]);
    expectDefault('toggle-whistle', [{ key: 'w' }]);
    expectDefault('toggle-finish', [{ key: 'e' }]);
    expectDefault('toggle-clap', [{ key: 'r' }]);
    expectDefault('bank-auto', [{ key: 'q', shift: true }]);
    expectDefault('bank-normal', [{ key: 'w', shift: true }]);
    expectDefault('bank-soft', [{ key: 'e', shift: true }]);
    expectDefault('bank-drum', [{ key: 'r', shift: true }]);
    expectDefault('addition-bank-auto', [{ key: 'q', alt: true }]);
    expectDefault('addition-bank-normal', [{ key: 'w', alt: true }]);
    expectDefault('addition-bank-soft', [{ key: 'e', alt: true }]);
    expectDefault('addition-bank-drum', [{ key: 'r', alt: true }]);
    expectDefault('sample-point-prev', [{ key: 'ArrowLeft', ctrl: true, shift: true }]);
    expectDefault('sample-point-next', [{ key: 'ArrowRight', ctrl: true, shift: true }]);
    expectDefault('copy-hitsound', [{ key: 'c', ctrl: true, shift: true }]);
    expectDefault('paste-hitsound', [{ key: 'v', ctrl: true, shift: true }]);
    expectDefault('undo', [{ key: 'z', ctrl: true }]);
    expectDefault('redo', [
      { key: 'y', ctrl: true },
      { key: 'z', ctrl: true, shift: true },
    ]);
    expectDefault('save', [{ key: 's', ctrl: true }]);
    expectDefault('select-all', [{ key: 'a', ctrl: true }]);
    expectDefault('copy', [{ key: 'c', ctrl: true }]);
    expectDefault('cut', [{ key: 'x', ctrl: true }]);
    expectDefault('paste', [{ key: 'v', ctrl: true }]);
    expectDefault('duplicate', [{ key: 'd', ctrl: true }]);
    expectDefault('delete', [{ key: 'Delete' }, { key: 'Backspace' }]);
    expectDefault('cancel', [{ key: 'Escape' }]);
    expectDefault('tool-select', [{ key: '1' }]);
    expectDefault('new-combo', [{ key: 'q' }]);
    expectDefault('rotate-cw90', [{ key: '>', ctrl: true }]);
    expectDefault('rotate-ccw90', [{ key: '<', ctrl: true }]);
    expectDefault('open-shortcuts', [{ key: '?', shift: true }]);
    expectDefault('open-difficulty', [{ key: 'o', ctrl: true }]);
  });
});

describe('matchEvent（默认绑定驱动，迁移自原 matchShortcut 语义）', () => {
  const m = new ShortcutManager();

  it('Ctrl/Cmd+O 打开难度菜单，普通 O 或额外修饰键不触发', () => {
    expect(m.matchEvent(key('o', { ctrl: true }))).toBe('open-difficulty');
    expect(m.matchEvent(key('O', { meta: true }))).toBe('open-difficulty');
    expect(m.matchEvent(key('o'))).toBeNull();
    expect(m.matchEvent(key('O', { ctrl: true, shift: true }))).toBeNull();
    expect(m.matchEvent(key('o', { ctrl: true, alt: true }))).toBeNull();
  });

  it('Delete / Backspace → delete；带修饰键不触发', () => {
    expect(m.matchEvent(key('Delete'))).toBe('delete');
    expect(m.matchEvent(key('Backspace'))).toBe('delete');
    expect(m.matchEvent(key('Delete', { ctrl: true }))).toBeNull();
  });

  it('Ctrl+Z → undo；Ctrl+Shift+Z / Ctrl+Y → redo', () => {
    expect(m.matchEvent(key('z', { ctrl: true }))).toBe('undo');
    expect(m.matchEvent(key('Z', { ctrl: true }))).toBe('undo');
    expect(m.matchEvent(key('z', { ctrl: true, shift: true }))).toBe('redo');
    expect(m.matchEvent(key('y', { ctrl: true }))).toBe('redo');
  });

  it('mac meta 键等价 ctrl', () => {
    expect(m.matchEvent(key('z', { meta: true }))).toBe('undo');
    expect(m.matchEvent(key('z', { meta: true, shift: true }))).toBe('redo');
    expect(m.matchEvent(key('v', { meta: true }))).toBe('paste');
  });

  it('Ctrl+S / Cmd+S → save；裸 s 不触发', () => {
    expect(m.matchEvent(key('s', { ctrl: true }))).toBe('save');
    expect(m.matchEvent(key('S', { meta: true }))).toBe('save');
    expect(m.matchEvent(key('s'))).toBeNull();
  });

  it('Ctrl+A/C/X/V/D → 全选/复制/剪切/粘贴/复制放置', () => {
    expect(m.matchEvent(key('a', { ctrl: true }))).toBe('select-all');
    expect(m.matchEvent(key('c', { ctrl: true }))).toBe('copy');
    expect(m.matchEvent(key('x', { ctrl: true }))).toBe('cut');
    expect(m.matchEvent(key('v', { ctrl: true }))).toBe('paste');
    expect(m.matchEvent(key('d', { ctrl: true }))).toBe('duplicate');
  });

  it('Ctrl+Shift+C/V → 复制/粘贴 hitsound（与物件复制区分）', () => {
    expect(m.matchEvent(key('c', { ctrl: true, shift: true }))).toBe('copy-hitsound');
    expect(m.matchEvent(key('v', { ctrl: true, shift: true }))).toBe('paste-hitsound');
    expect(m.matchEvent(key('c', { ctrl: true }))).toBe('copy');
    expect(m.matchEvent(key('v', { ctrl: true }))).toBe('paste');
  });

  it('Z/C/X/V 裸键 → 首物件/播放暂停/停止/尾物件（2026-10-06 新增；带修饰不触发）', () => {
    expect(m.matchEvent(key('z'))).toBe('jump-first-object');
    expect(m.matchEvent(key('c'))).toBe('toggle-play');
    expect(m.matchEvent(key('x'))).toBe('stop-playback');
    expect(m.matchEvent(key('v'))).toBe('jump-last-object');
    expect(m.matchEvent(key('Z'))).toBe('jump-first-object');
    expect(m.matchEvent(key('Space'))).toBe('toggle-play');
    // 带修饰键不触发裸键动作（Ctrl+Z/X/V/C 仍走编辑系动作）。
    expect(m.matchEvent(key('z', { ctrl: true }))).toBe('undo');
    expect(m.matchEvent(key('x', { ctrl: true }))).toBe('cut');
    expect(m.matchEvent(key('v', { ctrl: true }))).toBe('paste');
    expect(m.matchEvent(key('c', { ctrl: true }))).toBe('copy');
    expect(m.matchEvent(key('z', { shift: true }))).toBeNull();
    expect(m.matchEvent(key('x', { shift: true }))).toBeNull();
  });

  it('Esc → cancel（带修饰键不触发）', () => {
    expect(m.matchEvent(key('Escape'))).toBe('cancel');
    expect(m.matchEvent(key('Escape', { ctrl: true }))).toBeNull();
    expect(m.matchEvent(key('Escape', { shift: true }))).toBeNull();
  });

  it('W/E/R → 切换 whistle/finish/clap（带 ctrl 不触发）', () => {
    expect(m.matchEvent(key('w'))).toBe('toggle-whistle');
    expect(m.matchEvent(key('e'))).toBe('toggle-finish');
    expect(m.matchEvent(key('r'))).toBe('toggle-clap');
    expect(m.matchEvent(key('W'))).toBe('toggle-whistle');
    expect(m.matchEvent(key('w', { ctrl: true }))).toBeNull();
  });

  it('Shift+W/E/R → normal/soft/drum bank', () => {
    expect(m.matchEvent(key('W', { shift: true }))).toBe('bank-normal');
    expect(m.matchEvent(key('E', { shift: true }))).toBe('bank-soft');
    expect(m.matchEvent(key('R', { shift: true }))).toBe('bank-drum');
    expect(m.matchEvent(key('w', { shift: true }))).toBe('bank-normal'); // key 小写也认
  });

  it('Shift+Q → SampleSet Auto（lazer EditorToggleNormalAutoBank）', () => {
    expect(m.matchEvent(key('Q', { shift: true }))).toBe('bank-auto');
    expect(m.matchEvent(key('q', { shift: true }))).toBe('bank-auto');
    expect(m.matchEvent(key('q'))).toBe('new-combo'); // 裸 Q 与音效 bank 的修饰组合独立
  });

  it('Alt+Q/W/E/R → Additions Auto/Normal/Soft/Drum（lazer EditorToggleAddition*Bank）', () => {
    expect(m.matchEvent(key('q', { alt: true }))).toBe('addition-bank-auto');
    expect(m.matchEvent(key('w', { alt: true }))).toBe('addition-bank-normal');
    expect(m.matchEvent(key('e', { alt: true }))).toBe('addition-bank-soft');
    expect(m.matchEvent(key('r', { alt: true }))).toBe('addition-bank-drum');
  });

  it('Alt 严格匹配：Alt+W 不再顺带切 Whistle；W / Shift+W 不触发附加组；Alt+Shift+W 不触发', () => {
    expect(m.matchEvent(key('w', { alt: true }))).not.toBe('toggle-whistle');
    expect(m.matchEvent(key('w'))).toBe('toggle-whistle');
    expect(m.matchEvent(key('w', { shift: true }))).toBe('bank-normal');
    expect(m.matchEvent(key('w', { alt: true, shift: true }))).toBeNull();
    expect(m.matchEvent(key('w', { alt: true, ctrl: true }))).toBeNull();
  });

  it('Ctrl+Q/W/E/R 不绑定（stable 附加组键位；浏览器里 Ctrl+W = 关闭标签页，改用 Alt）', () => {
    for (const k of ['q', 'w', 'e', 'r']) expect(m.matchEvent(key(k, { ctrl: true }))).toBeNull();
  });

  it('mac Option+字母产生特殊字符：Alt 组合按物理键（code）匹配', () => {
    expect(m.matchEvent(key('œ', { alt: true, code: 'KeyQ' }))).toBe('addition-bank-auto');
    expect(m.matchEvent(key('∑', { alt: true, code: 'KeyW' }))).toBe('addition-bank-normal');
    expect(m.matchEvent(key('´', { alt: true, code: 'KeyE' }))).toBe('addition-bank-soft');
    expect(m.matchEvent(key('®', { alt: true, code: 'KeyR' }))).toBe('addition-bank-drum');
  });

  it('Ctrl+Shift+←/→ → 上一个 / 下一个样本点（lazer EditorSeekTo*SamplePoint）；Cmd 等价', () => {
    expect(m.matchEvent(key('ArrowLeft', { ctrl: true, shift: true }))).toBe('sample-point-prev');
    expect(m.matchEvent(key('ArrowRight', { ctrl: true, shift: true }))).toBe('sample-point-next');
    expect(m.matchEvent(key('ArrowRight', { meta: true, shift: true }))).toBe('sample-point-next');
    expect(m.matchEvent(key('ArrowRight', { shift: true }))).toBeNull();
  });

  it('F 不再绑定任何动作（2026-10-08 替换音效删除，改为拖入加入谱面音效组）', () => {
    expect(m.matchEvent(key('f'))).toBeNull();
    expect(m.matchEvent(key('F'))).toBeNull();
    expect(m.matchEvent(key('f', { ctrl: true }))).toBeNull();
    expect(m.matchEvent(key('f', { meta: true }))).toBeNull();
    expect(m.matchEvent(key('f', { shift: true }))).toBeNull();
  });

  it('Space → toggle-play（§十二 新增；带修饰键不触发）', () => {
    expect(m.matchEvent(key(' '))).toBe('toggle-play');
    expect(m.matchEvent(key('Space'))).toBe('toggle-play'); // 防御：已规范化键名
    expect(m.matchEvent(key(' ', { ctrl: true }))).toBeNull();
    expect(m.matchEvent(key(' ', { shift: true }))).toBeNull();
  });

  it('Shift+/（?）→ open-shortcuts；裸 / 不触发', () => {
    expect(m.matchEvent(key('?', { shift: true }))).toBe('open-shortcuts');
    expect(m.matchEvent(key('/'))).toBeNull();
    expect(m.matchEvent(key('?'))).toBeNull(); // 合成事件缺 shift 标记不认
  });

  it('1/2/3/4 → 选择、圆圈、滑条、转盘（模式限制由动作入口处理）', () => {
    expect(m.matchEvent(key('1'))).toBe('tool-select');
    expect(m.matchEvent(key('2'))).toBe('tool-circle');
    expect(m.matchEvent(key('3'))).toBe('tool-slider');
    expect(m.matchEvent(key('4'))).toBe('tool-spinner');
    expect(m.matchEvent(key('1', { shift: true }))).toBeNull();
  });

  it('Y / Ctrl+上下方向键不再触发；Ctrl+B / Ctrl+Shift+B / Ctrl+左右方向键映射 ppy 基础书签', () => {
    expect(m.matchEvent(key('y'))).toBeNull();
    expect(m.matchEvent(key('Y'))).toBeNull();
    expect(m.matchEvent(key('b'))).toBe('live-pen');
    expect(m.matchEvent(key('p'))).toBeNull();
    expect(m.matchEvent(key('b', { ctrl: true }))).toBe('bookmark-add');
    expect(m.matchEvent(key('b', { ctrl: true, shift: true }))).toBe('bookmark-remove');
    expect(m.matchEvent(key('ArrowLeft', { ctrl: true }))).toBe('bookmark-prev');
    expect(m.matchEvent(key('ArrowRight', { ctrl: true }))).toBe('bookmark-next');
    expect(m.matchEvent(key('ArrowUp', { ctrl: true }))).toBeNull();
    expect(m.matchEvent(key('ArrowDown', { ctrl: true }))).toBeNull();
  });

  it('选区变换：Ctrl+G/H/J、Ctrl+>/<（不加 Shift）、Ctrl+Shift+R/S', () => {
    expect(m.matchEvent(key('g', { ctrl: true }))).toBe('reverse-selection');
    expect(m.matchEvent(key('h', { ctrl: true }))).toBe('flip-horizontal');
    expect(m.matchEvent(key('j', { ctrl: true }))).toBe('flip-vertical');
    expect(m.matchEvent(key('>', { ctrl: true }))).toBe('rotate-cw90');
    expect(m.matchEvent(key('<', { ctrl: true }))).toBe('rotate-ccw90');
    expect(m.matchEvent(key('r', { ctrl: true, shift: true }))).toBe('rotate-popover');
    expect(m.matchEvent(key('s', { ctrl: true, shift: true }))).toBe('scale-popover');
  });

  it.each([
    [',', '<', 'rotate-ccw90'],
    ['.', '>', 'rotate-cw90'],
  ])('Ctrl/Cmd+%s（%s 键）触发 %s，无修饰或多按 Shift/Alt 不触发', (punctuation, symbol, action) => {
    for (const k of [punctuation, symbol]) {
      expect(m.matchEvent(key(k, { ctrl: true }))).toBe(action);
      expect(m.matchEvent(key(k, { meta: true }))).toBe(action);
      expect(m.matchEvent(key(k))).toBeNull();
      expect(m.matchEvent(key(k, { ctrl: true, shift: true }))).toBeNull();
      expect(m.matchEvent(key(k, { ctrl: true, alt: true }))).toBeNull();
    }
  });

  it('G / 大写G切换网格大小，修饰键严格匹配，Ctrl+G保持反选', () => {
    expect(m.matchEvent(key('g'))).toBe('cycle-grid-spacing');
    expect(m.matchEvent(key('G'))).toBe('cycle-grid-spacing');
    expect(m.matchEvent(key('g', { shift: true }))).toBe('toggle-position-grid');
    expect(m.matchEvent(key('G', { shift: true }))).toBe('toggle-position-grid');
    expect(m.matchEvent(key('g', { shift: true, ctrl: true }))).toBeNull();
    expect(m.matchEvent(key('g', { alt: true }))).toBeNull();
    expect(m.matchEvent(key('g', { ctrl: true }))).toBe('reverse-selection');
  });

  it('无关按键返回 null', () => {
    expect(m.matchEvent(key('a'))).toBeNull();
    expect(m.matchEvent(key('k'))).toBeNull();
  });

  it('T 默认绑定 toggle-distance-snap', () => {
    expect(m.matchEvent(key('t'))).toBe('toggle-distance-snap');
  });

  it('修饰键严格匹配：旧宽松命中（多按 Shift）不再触发', () => {
    // Ctrl+Shift+S 现为缩放对话框（ppy stable 作曲菜单），不再宽松命中 Ctrl+S 保存。
    expect(m.matchEvent(key('s', { ctrl: true, shift: true }))).toBe('scale-popover');
    expect(m.matchEvent(key('y', { ctrl: true, shift: true }))).toBeNull();
    expect(m.matchEvent(key('Delete', { shift: true }))).toBeNull();
    expect(m.matchEvent(key('a', { ctrl: true, shift: true }))).toBeNull();
  });
});

describe('自定义覆盖与一动作多绑定', () => {
  it('setBinding 后 matchEvent 由新绑定驱动，旧默认不再命中', () => {
    const m = new ShortcutManager();
    expect(m.setBinding('toggle-whistle', { key: 'k' })).toEqual({ ok: true });
    expect(m.matchEvent(key('k'))).toBe('toggle-whistle');
    expect(m.matchEvent(key('w'))).toBeNull();
    expect(m.isCustomized('toggle-whistle')).toBe(true);
  });

  it('绑定键规范化：setBinding 接受大写/空格原样事件键', () => {
    const m = new ShortcutManager();
    expect(m.setBinding('toggle-whistle', { key: 'K' })).toEqual({ ok: true });
    expect(m.getBindings('toggle-whistle')).toEqual([{ key: 'k' }]);
    expect(m.matchEvent(key('k'))).toBe('toggle-whistle');
    expect(m.setBinding('toggle-play', { key: ' ' })).toEqual({ ok: true }); // 同默认绑定之一 = 清除覆盖恢复默认
    // 2026-10-06 起 toggle-play 默认 = Space + C 双绑定，恢复默认后两个都在。
    expect(m.getBindings('toggle-play')).toEqual([{ key: 'Space' }, { key: 'c' }]);
    expect(m.isCustomized('toggle-play')).toBe(false);
  });

  it('一动作多绑定：redo 默认 Ctrl+Y 与 Ctrl+Shift+Z 双绑定均命中', () => {
    const m = new ShortcutManager();
    expect(m.matchEvent(key('y', { ctrl: true }))).toBe('redo');
    expect(m.matchEvent(key('z', { ctrl: true, shift: true }))).toBe('redo');
    expect(m.matchEvent(key('Delete'))).toBe('delete');
    expect(m.matchEvent(key('Backspace'))).toBe('delete');
  });

  it('重绑多绑定动作 → 单绑定替换整套默认', () => {
    const m = new ShortcutManager();
    expect(m.setBinding('redo', { key: 'u', ctrl: true })).toEqual({ ok: true });
    expect(m.matchEvent(key('u', { ctrl: true }))).toBe('redo');
    expect(m.matchEvent(key('y', { ctrl: true }))).toBeNull();
    expect(m.matchEvent(key('z', { ctrl: true, shift: true }))).toBeNull();
  });

  it('重设与自身既有绑定相同的键 → ok 且不产生覆盖（redo 双默认保持）', () => {
    const m = new ShortcutManager();
    expect(m.setBinding('undo', { key: 'z', ctrl: true })).toEqual({ ok: true });
    expect(m.isCustomized('undo')).toBe(false);
    expect(m.setBinding('redo', { key: 'y', ctrl: true })).toEqual({ ok: true });
    expect(m.isCustomized('redo')).toBe(false);
    expect(m.getBindings('redo')).toEqual([
      { key: 'y', ctrl: true },
      { key: 'z', ctrl: true, shift: true },
    ]);
  });

  it('未知动作 id → 抛错（编程错误不静默）', () => {
    const m = new ShortcutManager();
    expect(() => m.setBinding('nope', { key: 'q' })).toThrow();
    expect(() => m.getBindings('nope')).toThrow();
  });
});

describe('冲突检测（§十六：不静默覆盖）', () => {
  it.each([[',', '<', 'rotate-ccw90'], ['.', '>', 'rotate-cw90']])('Ctrl+%s 与 Ctrl+%s 视为同一绑定，不可绕过旋转冲突', (punctuation, symbol, action) => {
    const m = new ShortcutManager();
    expect(bindingSignature({ key: punctuation, ctrl: true })).toBe(bindingSignature({ key: symbol, ctrl: true }));
    expect(m.setBinding('toggle-whistle', { key: punctuation, ctrl: true })).toEqual({ ok: false, conflictWith: action });
    expect(m.setBinding(action, bindingFromEvent(key(punctuation, { ctrl: true })))).toEqual({ ok: true });
    expect(m.isCustomized(action)).toBe(false);
  });

  it('New Combo 的 Q 默认绑定受冲突检查保护', () => {
    const m = new ShortcutManager();
    expect(m.setBinding('toggle-whistle', { key: 'q' })).toEqual({ ok: false, conflictWith: 'new-combo' });
    expect(m.matchEvent(key('q'))).toBe('new-combo');
  });
  it('与他动作默认绑定冲突 → ok:false + conflictWith，且不写入', () => {
    const m = new ShortcutManager();
    expect(m.setBinding('toggle-whistle', { key: 'e' })).toEqual({ ok: false, conflictWith: 'toggle-finish' });
    // 未写入：两边绑定保持原样
    expect(m.matchEvent(key('e'))).toBe('toggle-finish');
    expect(m.matchEvent(key('w'))).toBe('toggle-whistle');
    expect(m.isCustomized('toggle-whistle')).toBe(false);
  });

  it('与他动作自定义绑定冲突 → 报告对方 actionId', () => {
    const m = new ShortcutManager();
    expect(m.setBinding('toggle-whistle', { key: 'k' })).toEqual({ ok: true });
    expect(m.setBinding('toggle-clap', { key: 'k' })).toEqual({ ok: false, conflictWith: 'toggle-whistle' });
    expect(m.matchEvent(key('k'))).toBe('toggle-whistle');
  });

  it('ctrl/meta 等价冲突：Cmd+Z 与默认 Ctrl+Z 视为同一键位', () => {
    const m = new ShortcutManager();
    expect(m.setBinding('toggle-clap', { key: 'z', meta: true })).toEqual({ ok: false, conflictWith: 'undo' });
  });

  it('修饰键不同不算冲突：Ctrl+E 可绑给 toggle-whistle', () => {
    const m = new ShortcutManager();
    expect(m.setBinding('toggle-whistle', { key: 'e', ctrl: true })).toEqual({ ok: true });
    expect(m.matchEvent(key('e', { ctrl: true }))).toBe('toggle-whistle');
    expect(m.matchEvent(key('e'))).toBe('toggle-finish');
    expect(m.matchEvent(key('e', { shift: true }))).toBe('bank-soft');
  });

  it('同动作内多绑定不互报冲突（redo 两个默认共存）', () => {
    const m = new ShortcutManager();
    // findConflict 排除自身
    expect(m.findConflict({ key: 'y', ctrl: true }, 'redo')).toBeNull();
    expect(m.findConflict({ key: 'y', ctrl: true })).toBe('redo');
  });

  it('清除绑定：setBinding(id, null) 恢复默认（自定义绑定释放键位）', () => {
    const m = new ShortcutManager();
    m.setBinding('toggle-whistle', { key: 'k' });
    expect(m.setBinding('toggle-whistle', null)).toEqual({ ok: true });
    expect(m.isCustomized('toggle-whistle')).toBe(false);
    expect(m.matchEvent(key('w'))).toBe('toggle-whistle');
    expect(m.matchEvent(key('k'))).toBeNull();
    // resetBinding 同义
    m.setBinding('toggle-whistle', { key: 'k' });
    m.resetBinding('toggle-whistle');
    expect(m.matchEvent(key('w'))).toBe('toggle-whistle');
  });

  it('resetAll 清空全部覆盖', () => {
    const m = new ShortcutManager();
    m.setBinding('toggle-whistle', { key: 'k' });
    m.setBinding('save', { key: 'F5' });
    m.resetAll();
    expect(m.isCustomized('toggle-whistle')).toBe(false);
    expect(m.isCustomized('save')).toBe(false);
    expect(m.matchEvent(key('s', { ctrl: true }))).toBe('save');
  });
});

describe('localStorage 持久化（§十七）', () => {
  it('旋转自定义绑定与旧存档标点绑定优先保留，重置回新默认', () => {
    const storage = fakeStorage({
      [SHORTCUTS_STORAGE_KEY]: JSON.stringify({ version: 1, overrides: {
        'rotate-cw90': [{ key: 'F6' }],
        'open-shortcuts': [{ key: ',', ctrl: true }],
      } }),
    });
    const m = ShortcutManager.load(storage);
    expect(m.matchEvent(key('F6'))).toBe('rotate-cw90');
    expect(m.matchEvent(key('.', { ctrl: true }))).toBeNull();
    expect(m.matchEvent(key(',', { ctrl: true }))).toBe('open-shortcuts');
    m.save(storage);
    expect(ShortcutManager.load(storage).matchEvent(key('<', { ctrl: true }))).toBe('open-shortcuts');
    m.resetBinding('rotate-cw90');
    expect(m.matchEvent(key('.', { ctrl: true }))).toBe('rotate-cw90');
  });

  it('新增 Q 默认不抢占旧存档的自定义动作，无论动作注册顺序', () => {
    const storage = fakeStorage({
      [SHORTCUTS_STORAGE_KEY]: JSON.stringify({ version: 1, overrides: { 'open-shortcuts': [{ key: 'q' }] } }),
    });
    const m = ShortcutManager.load(storage);
    expect(m.matchEvent(key('q'))).toBe('open-shortcuts');
    expect(m.getBindings('open-shortcuts')).toEqual([{ key: 'q' }]);
    m.resetBinding('open-shortcuts');
    expect(m.matchEvent(key('q'))).toBe('new-combo');
  });
  it('往返：覆盖保存后 load 恢复，键位映射生效', () => {
    const storage = fakeStorage();
    const m = new ShortcutManager();
    m.setBinding('toggle-whistle', { key: 'k' });
    m.setBinding('redo', { key: 'u', ctrl: true });
    m.save(storage);

    const raw = storage.dump()[SHORTCUTS_STORAGE_KEY];
    expect(raw).toBeDefined();
    const parsed = JSON.parse(raw) as { version: number; overrides: Record<string, ShortcutBinding[]> };
    expect(parsed.version).toBe(1);
    expect(parsed.overrides['toggle-whistle']).toEqual([{ key: 'k' }]);
    expect(parsed.overrides['redo']).toEqual([{ key: 'u', ctrl: true }]);

    const m2 = ShortcutManager.load(storage);
    expect(m2.matchEvent(key('k'))).toBe('toggle-whistle');
    expect(m2.matchEvent(key('w'))).toBeNull();
    expect(m2.matchEvent(key('u', { ctrl: true }))).toBe('redo');
    expect(m2.matchEvent(key('y', { ctrl: true }))).toBeNull();
    // 未覆盖动作保持默认
    expect(m2.matchEvent(key('s', { ctrl: true }))).toBe('save');
  });

  it('无存储记录 → 全默认', () => {
    const m = ShortcutManager.load(fakeStorage());
    expect(m.matchEvent(key(' '))).toBe('toggle-play');
    expect(m.isCustomized('toggle-play')).toBe(false);
  });

  it('坏数据容忍回退默认：非 JSON / 非对象 / 版本不符', () => {
    for (const bad of ['not json', '[1,2]', 'null', '"str"', '{"version":2,"overrides":{}}', '{"version":1}', '{"overrides":{}}']) {
      const storage = fakeStorage({ [SHORTCUTS_STORAGE_KEY]: bad });
      expect(loadOverrides(storage)).toEqual({});
      const m = ShortcutManager.load(storage);
      expect(m.matchEvent(key('w'))).toBe('toggle-whistle');
    }
  });

  it('坏数据容忍：未知动作与畸形绑定逐条跳过，合法条目保留', () => {
    const storage = fakeStorage({
      [SHORTCUTS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        overrides: {
          'no-such-action': [{ key: 'q' }],
          'toggle-whistle': [{ key: 'q' }],
          'toggle-finish': 'oops',
          'toggle-clap': [{ ctrl: true }],
          'bank-normal': [],
          undo: [{ key: 42 }],
        },
      }),
    });
    const overrides = loadOverrides(storage);
    expect(Object.keys(overrides)).toEqual(['toggle-whistle']);
    const m = ShortcutManager.load(storage);
    expect(m.matchEvent(key('q'))).toBe('toggle-whistle');
    expect(m.matchEvent(key('e'))).toBe('toggle-finish');
  });

  it('Phase 8 回归：Phase 6 旧存档（v1，无 node-next/node-prev 条目）加载 → 回退默认 ] / [，无迁移错误', () => {
    // 模拟 Phase 6 时期写出的存档：当时注册表尚无 node-next/node-prev，
    // 覆盖表自然没有这两个动作条目；加载后新增动作回退默认 ] / [。
    const storage = fakeStorage({
      [SHORTCUTS_STORAGE_KEY]: JSON.stringify({
        version: 1,
        overrides: { 'toggle-whistle': [{ key: 'q' }] },
      }),
    });
    const m = ShortcutManager.load(storage);
    // 旧覆盖保留生效；
    expect(m.matchEvent(key('q'))).toBe('toggle-whistle');
    expect(m.isCustomized('toggle-whistle')).toBe(true);
    // 新增动作回退默认（未标记为自定义）；
    expect(m.isCustomized('node-next')).toBe(false);
    expect(m.isCustomized('node-prev')).toBe(false);
    expect(m.getBindings('node-next')).toEqual([{ key: ']' }]);
    expect(m.getBindings('node-prev')).toEqual([{ key: '[' }]);
    expect(m.matchEvent(key(']'))).toBe('node-next');
    expect(m.matchEvent(key('['))).toBe('node-prev');
    // 再保存不丢既有覆盖、不产生迁移错误；重载后语义不变。
    m.save(storage);
    const m2 = ShortcutManager.load(storage);
    expect(m2.matchEvent(key('q'))).toBe('toggle-whistle');
    expect(m2.matchEvent(key(']'))).toBe('node-next');
    expect(m2.matchEvent(key('w'))).toBeNull(); // 旧默认 w 已被覆盖释放
  });

  it('存储访问抛错不崩：getItem 抛错回退默认，setItem 抛错静默', () => {
    const throwingGet = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {},
    };
    expect(loadOverrides(throwingGet)).toEqual({});
    const throwingSet = {
      getItem: () => null,
      setItem: () => {
        throw new Error('quota');
      },
    };
    expect(() => saveOverrides(throwingSet, { undo: [{ key: 'u', ctrl: true }] })).not.toThrow();
    expect(() => new ShortcutManager({ undo: [{ key: 'u', ctrl: true }] }).save(throwingSet)).not.toThrow();
  });
});

describe('formatBinding / formatBindings', () => {
  it.each([[',', '<', 'rotate-ccw90'], ['.', '>', 'rotate-cw90']])('Ctrl+%s 的录键、显示和默认 %s 统一且不带 Shift', (punctuation, symbol, action) => {
    const binding = bindingFromEvent(key(punctuation, { ctrl: true }));
    expect(binding).toEqual({ key: symbol, ctrl: true });
    expect(formatBinding(binding)).toBe(`Ctrl+${symbol}`);
    expect(formatBinding({ key: punctuation, ctrl: true })).toBe(`Ctrl+${symbol}`);
    const m = new ShortcutManager();
    expect(formatBindings(m.getBindings(action))).toBe(`Ctrl+${symbol}`);
    expect(filterShortcutActions(`Ctrl+${symbol}`, m.actions, id => m.getBindings(id)).map(a => a.id)).toEqual([action]);
    expect(bindingFromEvent(key(punctuation))).toEqual({ key: punctuation });
    expect(formatBinding({ key: punctuation })).toBe(punctuation);
  });

  it('修饰键 + 键名拼接', () => {
    expect(formatBinding({ key: 'z', ctrl: true, shift: true })).toBe('Ctrl+Shift+Z');
    expect(formatBinding({ key: 'z', ctrl: true })).toBe('Ctrl+Z');
    expect(formatBinding({ key: 'z', meta: true })).toBe('Cmd+Z');
    expect(formatBinding({ key: 'w', shift: true })).toBe('Shift+W');
    expect(formatBinding({ key: 'w', alt: true })).toBe('Alt+W');
    expect(formatBinding({ key: 'ArrowRight', ctrl: true, shift: true })).toBe('Ctrl+Shift+→');
    expect(formatBinding({ key: 'ArrowLeft', ctrl: true, shift: true })).toBe('Ctrl+Shift+←');
  });

  it('formatBindingGroup：同修饰单键组压缩为「Shift+Q/W/E/R」，否则逐个列出', () => {
    const shiftQwer = ['q', 'w', 'e', 'r'].map((k) => [{ key: k, shift: true }]);
    expect(formatBindingGroup(shiftQwer)).toBe('Shift+Q/W/E/R');
    const altQwer = ['q', 'w', 'e', 'r'].map((k) => [{ key: k, alt: true }]);
    expect(formatBindingGroup(altQwer)).toBe('Alt+Q/W/E/R');
    // 某个被改成别的修饰 → 不压缩
    expect(formatBindingGroup([[{ key: 'q', shift: true }], [{ key: 'w', alt: true }]])).toBe('Shift+Q · Alt+W');
    // 某个有多绑定 → 不压缩
    expect(
      formatBindingGroup([
        [{ key: 'q', shift: true }],
        [
          { key: 'w', shift: true },
          { key: 'n', shift: true },
        ],
      ]),
    ).toBe('Shift+Q · Shift+W / Shift+N');
    expect(formatBindingGroup([])).toBe('');
  });

  it('特殊键显示', () => {
    expect(formatBinding({ key: 'Space' })).toBe('Space');
    expect(formatBinding({ key: 'w' })).toBe('W');
    expect(formatBinding({ key: '1' })).toBe('1');
    expect(formatBinding({ key: 'Delete' })).toBe('Delete');
    expect(formatBinding({ key: 'Backspace' })).toBe('Backspace');
    expect(formatBinding({ key: 'Escape' })).toBe('Esc');
    expect(formatBinding({ key: '?', shift: true })).toBe('Shift+?');
    expect(formatBinding({ key: 'F5' })).toBe('F5');
  });

  it('多绑定用「 / 」连接；空数组为空串', () => {
    expect(
      formatBindings([
        { key: 'y', ctrl: true },
        { key: 'z', ctrl: true, shift: true },
      ]),
    ).toBe('Ctrl+Y / Ctrl+Shift+Z');
    expect(formatBindings([])).toBe('');
  });
});

describe('normalizeBindingKey', () => {
  it('单字符小写化；空格归一为 Space；命名键保持', () => {
    expect(normalizeBindingKey('W')).toBe('w');
    expect(normalizeBindingKey('w')).toBe('w');
    expect(normalizeBindingKey(' ')).toBe('Space');
    expect(normalizeBindingKey('Space')).toBe('Space');
    expect(normalizeBindingKey('Spacebar')).toBe('Space');
    expect(normalizeBindingKey('Delete')).toBe('Delete');
    expect(normalizeBindingKey('Esc')).toBe('Escape');
    expect(normalizeBindingKey('F5')).toBe('F5');
  });
});

describe('filterShortcutActions（§十五 面板搜索）', () => {
  const m = new ShortcutManager();
  const bindingsOf = (id: string) => m.getBindings(id);

  it('空查询返回全部动作', () => {
    expect(filterShortcutActions('', SHORTCUT_ACTIONS, bindingsOf)).toHaveLength(SHORTCUT_ACTIONS.length);
    expect(filterShortcutActions('   ', SHORTCUT_ACTIONS, bindingsOf)).toHaveLength(SHORTCUT_ACTIONS.length);
  });

  it('按英文别名过滤：whistle / finish / clap / bank', () => {
    expect(filterShortcutActions('whistle', SHORTCUT_ACTIONS, bindingsOf).map((a) => a.id)).toEqual(['toggle-whistle']);
    expect(filterShortcutActions('WHISTLE', SHORTCUT_ACTIONS, bindingsOf).map((a) => a.id)).toEqual(['toggle-whistle']);
    expect(filterShortcutActions('finish', SHORTCUT_ACTIONS, bindingsOf).map((a) => a.id)).toEqual(['toggle-finish']);
    expect(filterShortcutActions('clap', SHORTCUT_ACTIONS, bindingsOf).map((a) => a.id)).toEqual(['toggle-clap']);
    expect(filterShortcutActions('bank', SHORTCUT_ACTIONS, bindingsOf).map((a) => a.id)).toEqual([
      'bank-auto',
      'bank-normal',
      'bank-soft',
      'bank-drum',
      'addition-bank-auto',
      'addition-bank-normal',
      'addition-bank-soft',
      'addition-bank-drum',
    ]);
    expect(filterShortcutActions('additions', SHORTCUT_ACTIONS, bindingsOf).map((a) => a.id)).toEqual([
      'addition-bank-auto',
      'addition-bank-normal',
      'addition-bank-soft',
      'addition-bank-drum',
    ]);
    expect(filterShortcutActions('alt+w', SHORTCUT_ACTIONS, bindingsOf).map((a) => a.id)).toEqual(['addition-bank-normal']);
  });

  it('按中文名过滤', () => {
    expect(filterShortcutActions('撤销', SHORTCUT_ACTIONS, bindingsOf).map((a) => a.id)).toEqual(['undo']);
    expect(filterShortcutActions('替换', SHORTCUT_ACTIONS, bindingsOf).map((a) => a.id)).toEqual([]);
  });

  it('按键位显示串过滤（含空格分隔写法）', () => {
    expect(filterShortcutActions('ctrl+shift+z', SHORTCUT_ACTIONS, bindingsOf).map((a) => a.id)).toEqual(['redo']);
    expect(filterShortcutActions('ctrl shift z', SHORTCUT_ACTIONS, bindingsOf).map((a) => a.id)).toEqual(['redo']);
    // 'Backspace' 显示串含子串 'space'，delete 行一并命中（子串匹配语义，可接受）
    expect(filterShortcutActions('space', SHORTCUT_ACTIONS, bindingsOf).map((a) => a.id)).toEqual(['toggle-play', 'delete']);
  });

  it('无命中返回空数组', () => {
    expect(filterShortcutActions('zzzzz', SHORTCUT_ACTIONS, bindingsOf)).toEqual([]);
  });
});

describe('attachEditorShortcuts（DOM 薄封装）', () => {
  it('云端保存只响应 Ctrl+Alt+S 或 Cmd+Option+S，保留已有自定义绑定', () => {
    const m = new ShortcutManager();
    const mods = { ctrl: true, alt: true };
    expect(m.matchEvent(key('s', mods))).toBe('save-cloud');
    expect(m.matchEvent(key('s', { meta: true, alt: true }))).toBe('save-cloud');
    expect(m.matchEvent(key('ß', { meta: true, alt: true, code: 'KeyS' }))).toBe('save-cloud');
    expect(formatBindings(m.getBindings('save-cloud'))).toBe('Ctrl+Alt+S');
    expect(m.matchEvent(key('s', { ctrl: true }))).toBe('save');
    expect(m.matchEvent(key('s', { ctrl: true, shift: true }))).toBe('scale-popover');
    for (const other of [{}, { alt: true }, { ...mods, shift: true }]) {
      expect(m.matchEvent(key('s', other))).not.toBe('save-cloud');
    }

    const storage = fakeStorage();
    new ShortcutManager({ copy: [{ key: 's', ...mods }] }).save(storage);
    expect(ShortcutManager.load(storage).matchEvent(key('s', mods))).toBe('copy');
  });

  it('云端保存阻止默认行为，长按只上传一次，输入和挂起时放行', () => {
    const w = fakeWindow();
    const mods = { ctrl: true, alt: true };
    let calls = 0;
    let suspended = false;
    attachEditorShortcuts(w.target, new ShortcutManager(), {
      onSaveCloud: () => { calls++; },
    }, { isSuspended: () => suspended });
    const press = event('s', mods);
    w.fire(press.e);
    expect(press.prevented()).toBe(true);
    expect(calls).toBe(1);
    const held = event('s', { ...mods, repeat: true });
    w.fire(held.e);
    expect(held.prevented()).toBe(true);
    const typing = event('s', mods, { tagName: 'INPUT', type: 'text' });
    w.fire(typing.e);
    expect(typing.prevented()).toBe(false);
    suspended = true;
    const paused = event('s', mods);
    w.fire(paused.e);
    expect(paused.prevented()).toBe(false);
    expect(calls).toBe(1);
  });

  function fakeWindow() {
    let listener: ((e: unknown) => void) | null = null;
    return {
      target: {
        addEventListener: (type: string, fn: (e: unknown) => void) => {
          if (type === 'keydown') listener = fn;
        },
        removeEventListener: () => {
          listener = null;
        },
      } as unknown as Window,
      fire(e: unknown) {
        listener?.(e);
      },
      get active() {
        return listener !== null;
      },
    };
  }

  function event(
    key: string,
    mods: { ctrl?: boolean; meta?: boolean; shift?: boolean; alt?: boolean; repeat?: boolean } = {},
    target: unknown = null,
  ) {
    let prevented = false;
    return {
      e: {
        key,
        ctrlKey: mods.ctrl ?? false,
        metaKey: mods.meta ?? false,
        shiftKey: mods.shift ?? false,
        altKey: mods.alt ?? false,
        repeat: mods.repeat ?? false,
        target,
        preventDefault: () => void (prevented = true),
      },
      prevented: () => prevented,
    };
  }

  it('难度快捷键阻止浏览器打开文件，输入／挂起／长按不重复，改键与旧绑定优先级保持', () => {
    const w = fakeWindow();
    const manager = new ShortcutManager();
    let opened = 0;
    let suspended = false;
    attachEditorShortcuts(w.target, manager, { onOpenDifficulty: () => { opened++; } }, { isSuspended: () => suspended });
    const press = event('o', { ctrl: true });
    w.fire(press.e);
    expect(press.prevented()).toBe(true);
    w.fire(event('o', { ctrl: true, repeat: true }).e);
    for (const target of [{ tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { tagName: 'DIV', isContentEditable: true }]) {
      w.fire(event('o', { ctrl: true }, target).e);
    }
    suspended = true;
    w.fire(event('o', { ctrl: true }).e);
    expect(opened).toBe(1);
    suspended = false;
    expect(manager.setBinding('open-difficulty', { key: 'k' })).toEqual({ ok: true });
    w.fire(event('o', { ctrl: true }).e);
    w.fire(event('k').e);
    expect(opened).toBe(2);
    const storage = fakeStorage();
    manager.save(storage);
    expect(ShortcutManager.load(storage).matchEvent(key('k'))).toBe('open-difficulty');
    const existing = new ShortcutManager({ 'toggle-whistle': [{ key: 'o', ctrl: true }] });
    expect(existing.matchEvent(key('o', { ctrl: true }))).toBe('toggle-whistle');
  });

  it('Ctrl+逗号／句号实际调用双向旋转；长按不重复，输入框与弹窗挂起不触发', () => {
    const w = fakeWindow();
    const calls: string[] = [];
    let suspended = false;
    attachEditorShortcuts(w.target, new ShortcutManager(), {
      onTransform: kind => { calls.push(kind); },
    }, { isSuspended: () => suspended });
    for (const k of [',', '.']) {
      const press = event(k, { ctrl: true });
      w.fire(press.e);
      expect(press.prevented()).toBe(true);
      w.fire(event(k, { ctrl: true, repeat: true }).e);
      w.fire(event(k, { ctrl: true }, { tagName: 'INPUT' }).e);
    }
    expect(calls).toEqual(['rotate-ccw', 'rotate-cw']);
    suspended = true;
    const ignored = event('.', { ctrl: true });
    w.fire(ignored.e);
    expect(ignored.prevented()).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it('Shift+G派发网格开关；非连发、输入／弹窗挂起及用户改键保持', () => {
    const w = fakeWindow();
    const manager = new ShortcutManager();
    let toggles = 0;
    let cycles = 0;
    let suspended = false;
    attachEditorShortcuts(w.target, manager, {
      onTogglePositionGrid: () => { toggles++; },
      onCycleGridSpacing: () => { cycles++; },
    }, { isSuspended: () => suspended });
    const press = event('G', { shift: true });
    w.fire(press.e);
    expect(press.prevented()).toBe(true);
    w.fire(event('G', { shift: true, repeat: true }).e);
    for (const target of [{ tagName: 'INPUT' }, { tagName: 'TEXTAREA' }, { tagName: 'DIV', isContentEditable: true }]) {
      w.fire(event('G', { shift: true }, target).e);
    }
    suspended = true;
    w.fire(event('G', { shift: true }).e);
    expect(toggles).toBe(1);
    expect(cycles).toBe(0);
    suspended = false;
    w.fire(event('g').e);
    expect(cycles).toBe(1);
    expect(manager.setBinding('toggle-position-grid', { key: 'k' })).toEqual({ ok: true });
    w.fire(event('G', { shift: true }).e);
    w.fire(event('k').e);
    expect(toggles).toBe(2);
    const existing = new ShortcutManager({ 'toggle-whistle': [{ key: 'g', shift: true }] });
    expect(existing.matchEvent(key('G', { shift: true }))).toBe('toggle-whistle');
    expect(manager.matchEvent(key('g', { ctrl: true }))).toBe('reverse-selection');
  });

  it('G实际派发网格间距切换，按住不重复，输入框与弹窗挂起不触发；可改键', () => {
    const w = fakeWindow();
    const manager = new ShortcutManager();
    let called = 0;
    let suspended = false;
    attachEditorShortcuts(w.target, manager, { onCycleGridSpacing: () => { called++; } }, { isSuspended: () => suspended });
    const press = event('g');
    w.fire(press.e);
    expect(press.prevented()).toBe(true);
    w.fire(event('g', { repeat: true }).e);
    w.fire(event('g', {}, { tagName: 'INPUT' }).e);
    w.fire(event('g', {}, { tagName: 'TEXTAREA' }).e);
    suspended = true;
    w.fire(event('g').e);
    expect(called).toBe(1);
    suspended = false;
    expect(manager.setBinding('cycle-grid-spacing', { key: 'k' })).toEqual({ ok: true });
    w.fire(event('g').e);
    w.fire(event('k').e);
    expect(called).toBe(2);
    const existing = new ShortcutManager({ 'toggle-whistle': [{ key: 'g' }] });
    expect(existing.matchEvent(key('g'))).toBe('toggle-whistle');
  });

  it('Q 调用 New Combo，按住不重复，输入框／挂起／调用方拒绝不处理', () => {
    const w = fakeWindow();
    let called = 0;
    let suspended = false;
    let allowed = true;
    attachEditorShortcuts(w.target, new ShortcutManager(), {
      onToggleNewCombo: () => { if (!allowed) return false; called++; },
    }, { isSuspended: () => suspended });
    const press = event('q');
    w.fire(press.e);
    w.fire(event('q', { repeat: true }).e);
    expect(called).toBe(1);
    expect(press.prevented()).toBe(true);
    w.fire(event('q', {}, { tagName: 'INPUT' }).e);
    suspended = true;
    w.fire(event('q').e);
    expect(called).toBe(1);
    suspended = false;
    allowed = false;
    const ignored = event('q');
    w.fire(ignored.e);
    expect(ignored.prevented()).toBe(false);
    expect(called).toBe(1);
  });

  it('Q 未接入可选 New Combo handler 时保留原生事件', () => {
    const w = fakeWindow();
    attachEditorShortcuts(w.target, new ShortcutManager(), {});
    const press = event('q');
    w.fire(press.e);
    expect(press.prevented()).toBe(false);
  });

  it('Space → onTogglePlay 且 preventDefault（防页面滚动）', () => {
    const w = fakeWindow();
    let called = 0;
    const detach = attachEditorShortcuts(w.target, new ShortcutManager(), { onTogglePlay: () => called++ });
    const { e, prevented } = event(' ');
    w.fire(e);
    expect(called).toBe(1);
    expect(prevented()).toBe(true);
    detach();
    expect(w.active).toBe(false);
  });

  it('Shift+/ → onOpenShortcuts', () => {
    const w = fakeWindow();
    let called = 0;
    attachEditorShortcuts(w.target, new ShortcutManager(), { onOpenShortcuts: () => called++ });
    w.fire(event('?', { shift: true }).e);
    expect(called).toBe(1);
  });

  it('Z/C/X/V → onJumpFirst/onTogglePlay/onStop/onJumpLast（2026-10-06 新增）', () => {
    const w = fakeWindow();
    const calls: string[] = [];
    attachEditorShortcuts(w.target, new ShortcutManager(), {
      onJumpFirstObject: () => calls.push('first'),
      onTogglePlay: () => calls.push('play'),
      onStop: () => calls.push('stop'),
      onJumpLastObject: () => calls.push('last'),
    });
    w.fire(event('z').e);
    w.fire(event('c').e);
    w.fire(event('x').e);
    w.fire(event('v').e);
    expect(calls).toEqual(['first', 'play', 'stop', 'last']);
  });

  it('输入框 / 文本域 / 可编辑区域内不触发', () => {
    const w = fakeWindow();
    let called = 0;
    attachEditorShortcuts(w.target, new ShortcutManager(), { onTogglePlay: () => called++ });
    for (const t of [
      { tagName: 'INPUT' },
      { tagName: 'TEXTAREA' },
      { tagName: 'SELECT' },
      { tagName: 'DIV', isContentEditable: true },
    ]) {
      w.fire(event(' ', {}, t).e);
    }
    expect(called).toBe(0);
  });

  it('isSuspended 为 true 时全局快捷键挂起（不 dispatch、不 preventDefault）', () => {
    const w = fakeWindow();
    let called = 0;
    let suspended = true;
    attachEditorShortcuts(w.target, new ShortcutManager(), { onTogglePlay: () => called++ }, { isSuspended: () => suspended });
    const { e, prevented } = event(' ');
    w.fire(e);
    expect(called).toBe(0);
    expect(prevented()).toBe(false);
    suspended = false;
    w.fire(event(' ').e);
    expect(called).toBe(1);
  });

  it('音效 bank 快捷键 → onSetBank(scope, bank)：Shift = SampleSet，Alt = Additions；Alt 组合 preventDefault（防浏览器菜单）', () => {
    const w = fakeWindow();
    const calls: string[] = [];
    attachEditorShortcuts(w.target, new ShortcutManager(), { onSetBank: (scope, bank) => calls.push(`${scope}:${bank}`) });
    for (const k of ['q', 'w', 'e', 'r']) w.fire(event(k.toUpperCase(), { shift: true }).e);
    const altE = event('e', { alt: true });
    for (const k of ['q', 'w']) w.fire(event(k, { alt: true }).e);
    w.fire(altE.e);
    w.fire(event('r', { alt: true }).e);
    expect(calls).toEqual([
      'normal:auto',
      'normal:normal',
      'normal:soft',
      'normal:drum',
      'addition:auto',
      'addition:normal',
      'addition:soft',
      'addition:drum',
    ]);
    expect(altE.prevented()).toBe(true);
  });

  it('Ctrl+Shift+←/→ → onSeekSamplePoint(-1 / 1)', () => {
    const w = fakeWindow();
    const dirs: number[] = [];
    attachEditorShortcuts(w.target, new ShortcutManager(), { onSeekSamplePoint: (d) => void dirs.push(d) });
    w.fire(event('ArrowRight', { ctrl: true, shift: true }).e);
    w.fire(event('ArrowLeft', { ctrl: true, shift: true }).e);
    expect(dirs).toEqual([1, -1]);
  });

  it('按住不放（keydown repeat）：开关 / bank / 播放不重复触发但仍 preventDefault；撤销 / 样本点跳转 / Tab 可连发（lazer e.Repeat）', () => {
    const w = fakeWindow();
    const calls: string[] = [];
    attachEditorShortcuts(w.target, new ShortcutManager(), {
      onToggleAddition: (f) => calls.push(f),
      onSetBank: (scope, bank) => calls.push(`${scope}:${bank}`),
      onTogglePlay: () => calls.push('play'),
      onUndo: () => calls.push('undo'),
      onSeekSamplePoint: (d) => void calls.push(`seek${d}`),
      onCycleNodeFocus: (d) => void calls.push(`tab${d}`),
    });
    w.fire(event('w').e);
    const heldW = event('w', { repeat: true });
    w.fire(heldW.e);
    const heldSpace = event(' ', { repeat: true });
    w.fire(heldSpace.e);
    w.fire(event('w', { shift: true, repeat: true }).e);
    w.fire(event('w', { alt: true, repeat: true }).e);
    expect(calls).toEqual(['whistle']);
    expect(heldW.prevented()).toBe(true);
    expect(heldSpace.prevented()).toBe(true); // 按住 Space 不滚动页面
    w.fire(event('z', { ctrl: true, repeat: true }).e);
    w.fire(event('ArrowRight', { ctrl: true, shift: true, repeat: true }).e);
    w.fire(event(']', { repeat: true }).e);
    expect(calls).toEqual(['whistle', 'undo', 'seek1', 'tab1']);
  });

  it('自定义覆盖经 attach 生效；无 handler 的动作不 preventDefault', () => {
    const w = fakeWindow();
    const m = new ShortcutManager();
    m.setBinding('toggle-whistle', { key: 'k' });
    let flag: string | null = null;
    let dsToggles = 0;
    attachEditorShortcuts(w.target, m, {
      onToggleAddition: (f) => (flag = f),
      onToggleDistanceSnap: () => { dsToggles++; },
    });
    w.fire(event('k').e);
    expect(flag).toBe('whistle');
    w.fire(event('t').e);
    expect(dsToggles).toBe(1);
    // w 已无绑定 → 不触发
    flag = null;
    const { e, prevented } = event('w');
    w.fire(e);
    expect(flag).toBeNull();
    expect(prevented()).toBe(false);
    // 有绑定但无 handler（onUndo 未传）→ 不 preventDefault
    const save = event('z', { ctrl: true });
    w.fire(save.e);
    expect(save.prevented()).toBe(false);
  });
});

describe('滑条节点聚焦快捷键（Phase 7，§十四：Tab / Shift+Tab）', () => {
  // attach 测试的局部 DOM 假身（与「attachEditorShortcuts（DOM 薄封装）」块同款，函数作用域不可跨块复用）。
  function fakeWindow2() {
    let listener: ((e: unknown) => void) | null = null;
    return {
      target: {
        addEventListener: (type: string, fn: (e: unknown) => void) => {
          if (type === 'keydown') listener = fn;
        },
        removeEventListener: () => {
          listener = null;
        },
      } as unknown as Window,
      fire(e: unknown) {
        listener?.(e);
      },
    };
  }

  function event2(key: string, mods: { ctrl?: boolean; meta?: boolean; shift?: boolean } = {}, target: unknown = null) {
    let prevented = false;
    return {
      e: { key, ctrlKey: mods.ctrl ?? false, metaKey: mods.meta ?? false, shiftKey: mods.shift ?? false, target, preventDefault: () => void (prevented = true) },
      prevented: () => prevented,
    };
  }

  it('注册表：node-next = ]，node-prev = [（音效分组，默认无冲突）', () => {
    const m = new ShortcutManager();
    expect(m.getBindings('node-next')).toEqual([{ key: ']' }]);
    expect(m.getBindings('node-prev')).toEqual([{ key: '[' }]);
    expect(m.getAction('node-next').category).toBe('音效');
    // 默认绑定两两无冲突由注册表总测试覆盖；此处显式验证 ] 不与他动作撞车。
    const conflictNext = m.findConflict({ key: ']' }, 'node-next');
    expect(conflictNext).toBeNull();
  });

  it('matchEvent：] → node-next，[ → node-prev；W/E/R 不受影响', () => {
    const m = new ShortcutManager();
    expect(m.matchEvent(key(']'))).toBe('node-next');
    expect(m.matchEvent(key('['))).toBe('node-prev');
    expect(m.matchEvent(key('w'))).toBe('toggle-whistle');
    expect(m.matchEvent(key('e', { shift: true }))).toBe('bank-soft');
  });

  it('他动作改绑 ] → 冲突提示（不静默覆盖）', () => {
    const m = new ShortcutManager();
    const r = m.setBinding('toggle-whistle', { key: ']' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.conflictWith).toBe('node-next');
  });

  it('attach：handler 返回 false 时不 preventDefault（无单选滑条 → 保留原生语义）', () => {
    const w = fakeWindow2();
    let dir: number | null = null;
    let handled = true;
    attachEditorShortcuts(w.target, new ShortcutManager(), {
      onCycleNodeFocus: (d) => {
        dir = d;
        return handled;
      },
    });
    // 有单选滑条：循环聚焦 + 拦截默认。
    const t1 = event2(']');
    w.fire(t1.e);
    expect(dir).toBe(1);
    expect(t1.prevented()).toBe(true);
    const t2 = event2('[');
    w.fire(t2.e);
    expect(dir).toBe(-1);
    expect(t2.prevented()).toBe(true);
    // 无单选滑条：handler 返回 false → 不 preventDefault。
    handled = false;
    const t3 = event2(']');
    w.fire(t3.e);
    expect(t3.prevented()).toBe(false);
  });

  it('attach：输入框内 ] / [ 不触发（既有忽略逻辑覆盖新动作）', () => {
    const w = fakeWindow2();
    let called = 0;
    attachEditorShortcuts(w.target, new ShortcutManager(), { onCycleNodeFocus: () => void called++ });
    w.fire(event2(']', {}, { tagName: 'INPUT' }).e);
    w.fire(event2('[', {}, { tagName: 'TEXTAREA' }).e);
    expect(called).toBe(0);
  });

  it('formatBinding：Tab 显示为 Tab', () => {
    expect(formatBinding({ key: 'Tab' })).toBe('Tab');
    expect(formatBinding({ key: 'Tab', shift: true })).toBe('Shift+Tab');
  });
});

describe('Alt 修饰（2026-10-08 Additions 快捷键）：冲突 / 持久化 / 面板录键', () => {
  it('他动作改绑 Alt+W → 与 Additions Normal 冲突；改绑 Ctrl+W 不冲突（修饰不同）', () => {
    const m = new ShortcutManager();
    const r = m.setBinding('toggle-whistle', { key: 'w', alt: true });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.conflictWith).toBe('addition-bank-normal');
    expect(m.findConflict({ key: 'w', ctrl: true })).toBeNull();
  });

  it('alt 绑定随覆盖表存取；alt 非布尔视为坏数据丢弃', () => {
    const storage = fakeStorage();
    const m = new ShortcutManager();
    expect(m.setBinding('toggle-whistle', { key: 'k', alt: true }).ok).toBe(true);
    m.save(storage);
    const loaded = ShortcutManager.load(storage);
    expect(loaded.getBindings('toggle-whistle')).toEqual([{ key: 'k', alt: true }]);
    expect(loaded.matchEvent(key('k', { alt: true }))).toBe('toggle-whistle');
    expect(loaded.matchEvent(key('k'))).toBeNull();
    const bad = fakeStorage({
      [SHORTCUTS_STORAGE_KEY]: JSON.stringify({ version: 1, overrides: { 'toggle-whistle': [{ key: 'k', alt: 'yes' }] } }),
    });
    expect(loadOverrides(bad)).toEqual({});
  });

  it('bindingFromEvent：录入修饰键（含 Alt）；Alt 组合取物理键（mac Option 特殊字符）', () => {
    expect(bindingFromEvent({ key: 'W', ctrlKey: false, metaKey: false, shiftKey: true, altKey: false })).toEqual({ key: 'w', shift: true });
    expect(bindingFromEvent({ key: 'œ', code: 'KeyQ', ctrlKey: false, metaKey: false, shiftKey: false, altKey: true })).toEqual({
      key: 'q',
      alt: true,
    });
    expect(bindingFromEvent({ key: 'ArrowRight', ctrlKey: true, metaKey: false, shiftKey: true, altKey: false })).toEqual({
      key: 'ArrowRight',
      ctrl: true,
      shift: true,
    });
  });
});

describe('Ctrl+C / X / A 让位给原生文字操作（2026-10-11 交互审查）', () => {
  function setup(selectionText: string) {
    let listener: ((e: unknown) => void) | null = null;
    const target = {
      addEventListener: (type: string, fn: (e: unknown) => void) => { if (type === 'keydown') listener = fn; },
      removeEventListener: () => { listener = null; },
      getSelection: () => ({ isCollapsed: selectionText === '', toString: () => selectionText }),
    } as unknown as Window;
    const fire = (key: string, ctrl = true) => {
      let prevented = false;
      listener?.({ key, ctrlKey: ctrl, metaKey: false, shiftKey: false, altKey: false, repeat: false, target: null, preventDefault: () => { prevented = true; } });
      return prevented;
    };
    return { target, fire };
  }

  it('页面有文字选区：复制 / 剪切让位给浏览器原生，Ctrl+A 仍触发编辑器全选', () => {
    const { target, fire } = setup('警告文字');
    const calls: string[] = [];
    attachEditorShortcuts(target, new ShortcutManager(), { onCopy: () => { calls.push('copy'); }, onCut: () => { calls.push('cut'); }, onSelectAll: () => { calls.push('all'); } });
    expect(fire('c')).toBe(false);
    expect(fire('x')).toBe(false);
    expect(fire('a')).toBe(true);
    expect(calls).toEqual(['all']);
  });

  it('没有文字选区：照常走编辑器；handler 返回 false（无可复制物件）则不拦截', () => {
    const { target, fire } = setup('');
    let copied = 0;
    attachEditorShortcuts(target, new ShortcutManager(), { onCopy: () => { copied++; return false; }, onSelectAll: () => undefined });
    expect(fire('c')).toBe(false);
    expect(copied).toBe(1);
    expect(fire('a')).toBe(true);
  });
});

describe('isTypingTarget：只有打字类控件才挡快捷键（2026-10-11 交互审查）', () => {
  const input = (type: string) => ({ tagName: 'INPUT', isContentEditable: false, type });
  it('文本类输入框 / 下拉 / 多行 / 可编辑区：全部让给打字', () => {
    for (const t of ['text', 'search', 'number', 'url', 'email', 'password']) expect(isTypingTarget(input(t), 'w'), t).toBe(true);
    expect(isTypingTarget({ tagName: 'TEXTAREA', isContentEditable: false }, 'w')).toBe(true);
    expect(isTypingTarget({ tagName: 'SELECT', isContentEditable: false }, 'w')).toBe(true);
    expect(isTypingTarget({ tagName: 'DIV', isContentEditable: true }, 'w')).toBe(true);
  });
  it('滑块 / 复选框：W/E/R 等快捷键照常；Space / 方向键保留原生', () => {
    for (const t of ['range', 'checkbox', 'radio']) {
      expect(isTypingTarget(input(t), 'w'), t).toBe(false);
      expect(isTypingTarget(input(t), ' '), t).toBe(true);
      expect(isTypingTarget(input(t), 'ArrowLeft'), t).toBe(true);
    }
  });
  it('普通元素不挡', () => {
    expect(isTypingTarget({ tagName: 'BUTTON', isContentEditable: false }, 'w')).toBe(false);
  });
});

describe('live-pen hold', () => {
  function setup(accepted = true) {
    const target = new EventTarget();
    const manager = new ShortcutManager();
    const start = vi.fn(() => accepted);
    const end = vi.fn();
    const toggle = vi.fn();
    let suspended = false;
    const dispose = attachEditorShortcuts(target as Window, manager, {
      onLivePenHoldStart: start, onLivePenHoldEnd: end, onToggleLivePen: toggle,
    }, { isSuspended: () => suspended });
    function fire(type: 'keydown' | 'keyup' | 'blur', init: KeyboardEventInit = {}) {
      const event = Object.assign(new Event(type, { cancelable: true }), {
        key: 'b', code: 'KeyB', ctrlKey: false, shiftKey: false, metaKey: false, altKey: false, ...init,
      });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    }
    return { fire, manager, start, end, toggle, dispose, suspend: () => { suspended = true; } };
  }

  it('只响应首次按下，松键一次结束，不再走旧的 toggle', () => {
    const { fire, start, end, toggle } = setup();
    expect(fire('keydown')).toBe(true);
    expect(fire('keydown', { repeat: true })).toBe(true);
    expect(start).toHaveBeenCalledOnce();
    expect(toggle).not.toHaveBeenCalled();
    fire('keyup', { key: 'x', code: 'KeyX' });
    expect(end).not.toHaveBeenCalled();
    fire('keyup', { key: 'B', code: '' });
    fire('keyup');
    expect(end).toHaveBeenCalledOnce();
  });

  it('挂起后即使字符发生变化也按原物理键释放', () => {
    const { fire, end, suspend } = setup();
    fire('keydown');
    suspend();
    fire('keyup', { key: 'β', code: 'KeyB' });
    expect(end).toHaveBeenCalledOnce();
  });

  it('自定义 Ctrl+B 先松 Ctrl 就结束，不等 B 抬起', () => {
    const { fire, manager, end } = setup();
    expect(manager.setBinding('bookmark-add', { key: 'F13' }).ok).toBe(true);
    expect(manager.setBinding('live-pen', { key: 'b', ctrl: true }).ok).toBe(true);
    expect(fire('keydown', { ctrlKey: true })).toBe(true);
    fire('keyup', { key: 'Control', code: 'ControlLeft' });
    expect(end).toHaveBeenCalledOnce();
    fire('keyup');
    expect(end).toHaveBeenCalledOnce();
  });

  it('失焦和解绑分别释放一次，解绑后不再响应', () => {
    const { fire, dispose, start, end } = setup();
    fire('keydown');
    fire('blur');
    fire('keyup');
    expect(end).toHaveBeenCalledOnce();
    fire('keydown');
    dispose();
    fire('keydown');
    fire('keyup');
    expect(start).toHaveBeenCalledTimes(2);
    expect(end).toHaveBeenCalledTimes(2);
  });

  it('拒绝开启时保留默认行为且不登记释放', () => {
    const { fire, start, end, dispose } = setup(false);
    expect(fire('keydown')).toBe(false);
    expect(start).toHaveBeenCalledOnce();
    fire('keyup');
    fire('blur');
    dispose();
    expect(end).not.toHaveBeenCalled();
  });
});
