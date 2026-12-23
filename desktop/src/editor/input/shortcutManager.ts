// Shortcut Manager（Sound Editor Phase 6，用户 §十二-十七）。
// 动作注册表（中文 label + 英文别名搜索词 + 默认绑定）+ 绑定模型（默认 + 用户覆盖）
// + matchEvent 由绑定表驱动（替代 Phase 1-5 的硬编码 switch）+ 冲突检测（不静默覆盖）
// + localStorage 持久化（osl-editor-shortcuts v1，坏数据容忍回退默认）。
// 默认键位与收缩后现状完全一致（W/E/R、Shift+W/E/R、F、Ctrl+Shift+C/V、Ctrl+Z/Y、
// Ctrl+Shift+Z、1-4、Delete/Backspace、Esc），另有 Space/C = 播放/暂停、
// X = 停止、Z = 跳到第一个物件、V = 跳到最后一个物件、Shift+/ = 快捷键面板。
// 纯 TS 零 React 依赖，全部可单测；attachEditorShortcuts 为 DOM 薄封装（忽略输入框、
// 支持 isSuspended 挂起——快捷键面板打开时全局快捷键暂停）。
// 2026-10-08 音效快捷键：Shift+Q/W/E/R = SampleSet Auto/Normal/Soft/Drum；
// Ctrl+Q/W/E/R = Additions Auto/Normal/Soft/Drum（桌面客户端不受浏览器 Ctrl+W 关标签限制，沿用 stable 默认 Ctrl）；
// Ctrl+Shift+←/→ = 上一个 / 下一个样本点（lazer EditorSeekTo*SamplePoint）；
// 按住不放的 keydown repeat 只对 repeatable 动作连发（lazer 开关 / bank / 播放均忽略 e.Repeat）。

export type ShortcutCategory = '播放' | '音效' | '编辑' | '工具' | '视图';

/** 选区变换种类（stable 作曲菜单：反选 / 翻转 / 旋转 / 缩放；后两者开悬浮胶囊）。 */
export type TransformKind =
  | 'reverse'
  | 'flip-h'
  | 'flip-v'
  | 'rotate-cw'
  | 'rotate-ccw'
  | 'rotate-popover'
  | 'scale-popover';

/** 面板分组显示顺序。 */
export const SHORTCUT_CATEGORY_ORDER: readonly ShortcutCategory[] = ['播放', '音效', '编辑', '工具', '视图'];

export interface ShortcutBinding {
  /** 规范化键名：单字符小写；'Space'；命名键原样（'Delete'/'Backspace'/'Escape'/'F5'…）。 */
  key: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  alt?: boolean;
}

export interface ShortcutEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey?: boolean;
  /** 物理键（KeyboardEvent.code）：Alt 组合按它匹配（mac Option+字母的 key 是特殊字符）。 */
  code?: string;
}

export interface ShortcutActionDef {
  id: string;
  /** 显示名（中文，含英文别名，如「切换 Whistle（口哨）」）。 */
  label: string;
  /** 搜索别名（小写，空格分隔；label 之外的补充词）。 */
  keywords: string;
  category: ShortcutCategory;
  /** 默认绑定（一个动作可多绑定，如 redo = Ctrl+Y + Ctrl+Shift+Z）。 */
  defaults: readonly ShortcutBinding[];
  /** 按住不放时 keydown repeat 是否连发（缺省否：开关类按住会来回翻转）。 */
  repeatable?: boolean;
}

export const SHORTCUT_ACTIONS: readonly ShortcutActionDef[] = [
  // ---- 播放 ----
  { id: 'toggle-play', label: '播放 / 暂停', keywords: 'play pause toggle-play space', category: '播放', defaults: [{ key: 'Space' }, { key: 'c' }] },
  { id: 'stop-playback', label: '停止（回到开头）', keywords: 'stop 停止 playback x', category: '播放', defaults: [{ key: 'x' }] },
  { id: 'jump-first-object', label: '跳到第一个物件', keywords: 'jump first object 跳转 第一个 物件 z start', category: '播放', defaults: [{ key: 'z' }] },
  { id: 'jump-last-object', label: '跳到最后一个物件', keywords: 'jump last object 跳转 最后 物件 v end', category: '播放', defaults: [{ key: 'v' }] },
  { id: 'bookmark-add', label: '添加书签', keywords: 'bookmark add 书签 添加 ctrl+b', category: '播放', defaults: [{ key: 'b', ctrl: true }] },
  { id: 'bookmark-remove', label: '移除最近书签', keywords: 'bookmark remove delete 书签 移除 删除 ctrl+shift+b', category: '播放', defaults: [{ key: 'b', ctrl: true, shift: true }] },
  { id: 'bookmark-prev', label: '跳到上一个书签', keywords: 'bookmark previous prev jump 书签 上一个 跳转', category: '播放', defaults: [{ key: 'ArrowLeft', ctrl: true }], repeatable: true },
  { id: 'bookmark-next', label: '跳到下一个书签', keywords: 'bookmark next jump 书签 下一个 跳转', category: '播放', defaults: [{ key: 'ArrowRight', ctrl: true }], repeatable: true },
  // ---- 音效 ----
  { id: 'toggle-whistle', label: '切换 Whistle（口哨）', keywords: 'whistle 口哨 addition', category: '音效', defaults: [{ key: 'w' }] },
  { id: 'toggle-finish', label: '切换 Finish（终音）', keywords: 'finish 终音 addition', category: '音效', defaults: [{ key: 'e' }] },
  { id: 'toggle-clap', label: '切换 Clap（拍手）', keywords: 'clap 拍手 addition', category: '音效', defaults: [{ key: 'r' }] },
  // SampleSet（hitnormal 侧 bank）/ Additions（附加侧 bank）：Shift / Ctrl + Q/W/E/R（Q = Auto）。
  { id: 'bank-auto', label: 'SampleSet 设为 Auto（跟随红/绿线）', keywords: 'bank auto sampleset 音效组 inherit 继承', category: '音效', defaults: [{ key: 'q', shift: true }] },
  { id: 'bank-normal', label: 'SampleSet 设为 Normal', keywords: 'bank normal sampleset 音效组', category: '音效', defaults: [{ key: 'w', shift: true }] },
  { id: 'bank-soft', label: 'SampleSet 设为 Soft', keywords: 'bank soft sampleset 音效组', category: '音效', defaults: [{ key: 'e', shift: true }] },
  { id: 'bank-drum', label: 'SampleSet 设为 Drum', keywords: 'bank drum sampleset 音效组', category: '音效', defaults: [{ key: 'r', shift: true }] },
  { id: 'addition-bank-auto', label: 'Additions 设为 Auto（跟随 SampleSet）', keywords: 'bank auto additions addition 附加 inherit 继承', category: '音效', defaults: [{ key: 'q', ctrl: true }] },
  { id: 'addition-bank-normal', label: 'Additions 设为 Normal', keywords: 'bank normal additions addition 附加', category: '音效', defaults: [{ key: 'w', ctrl: true }] },
  { id: 'addition-bank-soft', label: 'Additions 设为 Soft', keywords: 'bank soft additions addition 附加', category: '音效', defaults: [{ key: 'e', ctrl: true }] },
  { id: 'addition-bank-drum', label: 'Additions 设为 Drum', keywords: 'bank drum additions addition 附加', category: '音效', defaults: [{ key: 'r', ctrl: true }] },
  { id: 'copy-hitsound', label: '复制 Hitsound', keywords: 'copy hitsound 复制音效', category: '音效', defaults: [{ key: 'c', ctrl: true, shift: true }] },
  { id: 'paste-hitsound', label: '粘贴 Hitsound', keywords: 'paste hitsound 粘贴音效', category: '音效', defaults: [{ key: 'v', ctrl: true, shift: true }] },
  // ---- 滑条节点聚焦（Tab 改用于呼出音效序号组圆盘，节点切换默认改绑为 ] / [）----
  { id: 'node-next', label: '滑条节点：聚焦下一个', keywords: 'node next ] 节点 滑条 slider focus 聚焦', category: '音效', defaults: [{ key: ']' }], repeatable: true },
  { id: 'node-prev', label: '滑条节点：聚焦上一个', keywords: 'node prev [ 节点 滑条 slider focus 聚焦', category: '音效', defaults: [{ key: '[' }], repeatable: true },
  // 样本点跳转（lazer EditorSeekToPrevious/NextSamplePoint）：物件起点 + 滑条身子 / 折返 / 尾；
  // 跳到后选中该物件并聚焦该部位（lazer 在该点弹音效浮窗，这里面板即音效编辑）。
  {
    id: 'sample-point-prev',
    label: '跳到上一个样本点（并选中该部位）',
    keywords: 'seek previous sample point 样本点 跳转 上一个 节点 部位',
    category: '音效',
    defaults: [{ key: 'ArrowLeft', ctrl: true, shift: true }],
    repeatable: true,
  },
  {
    id: 'sample-point-next',
    label: '跳到下一个样本点（并选中该部位）',
    keywords: 'seek next sample point 样本点 跳转 下一个 节点 部位',
    category: '音效',
    defaults: [{ key: 'ArrowRight', ctrl: true, shift: true }],
    repeatable: true,
  },
  // ---- 编辑 ----
  { id: 'undo', label: '撤销', keywords: 'undo 撤销', category: '编辑', defaults: [{ key: 'z', ctrl: true }], repeatable: true },
  {
    id: 'redo',
    label: '重做',
    keywords: 'redo 重做',
    category: '编辑',
    defaults: [
      { key: 'y', ctrl: true },
      { key: 'z', ctrl: true, shift: true },
    ],
    repeatable: true,
  },
  { id: 'save', label: '保存', keywords: 'save 保存 本地', category: '编辑', defaults: [{ key: 's', ctrl: true }] },
  { id: 'save-cloud', label: '保存到云端', keywords: 'save cloud upload 保存 云端 上传', category: '编辑', defaults: [{ key: 's', ctrl: true, alt: true }] },
  { id: 'select-all', label: '全选', keywords: 'select all 全选', category: '编辑', defaults: [{ key: 'a', ctrl: true }], repeatable: true },
  { id: 'copy', label: '复制物件', keywords: 'copy 复制', category: '编辑', defaults: [{ key: 'c', ctrl: true }], repeatable: true },
  { id: 'cut', label: '剪切物件', keywords: 'cut 剪切', category: '编辑', defaults: [{ key: 'x', ctrl: true }], repeatable: true },
  { id: 'paste', label: '粘贴物件', keywords: 'paste 粘贴', category: '编辑', defaults: [{ key: 'v', ctrl: true }], repeatable: true },
  { id: 'duplicate', label: '复制放置（Duplicate）', keywords: 'duplicate clone 复制放置', category: '编辑', defaults: [{ key: 'd', ctrl: true }] },
  { id: 'delete', label: '删除选中', keywords: 'delete backspace 删除', category: '编辑', defaults: [{ key: 'Delete' }, { key: 'Backspace' }], repeatable: true },
  { id: 'cancel', label: '取消 / 清除选择', keywords: 'cancel escape esc 取消', category: '编辑', defaults: [{ key: 'Escape' }] },
  // 选区变换（ppy stable 作曲菜单，2026-10-14）：反选 / 翻转 / 90° 旋转 / 悬浮胶囊旋转与缩放。
  { id: 'reverse-selection', label: '反选（时间镜像 + 滑条路径反转）', keywords: 'reverse 反选 mirror 镜像 时间', category: '编辑', defaults: [{ key: 'g', ctrl: true }] },
  { id: 'flip-horizontal', label: '左右翻转', keywords: 'flip horizontal mirror 左右 翻转', category: '编辑', defaults: [{ key: 'h', ctrl: true }] },
  { id: 'flip-vertical', label: '上下翻转', keywords: 'flip vertical mirror 上下 翻转', category: '编辑', defaults: [{ key: 'j', ctrl: true }] },
  { id: 'rotate-cw90', label: '顺时针旋转 90°', keywords: 'rotate clockwise 90 顺时针 旋转', category: '编辑', defaults: [{ key: '>', ctrl: true }] },
  { id: 'rotate-ccw90', label: '逆时针旋转 90°', keywords: 'rotate counterclockwise ccw 逆时针 旋转', category: '编辑', defaults: [{ key: '<', ctrl: true }] },
  { id: 'rotate-popover', label: '旋转（悬浮胶囊）', keywords: 'rotate popover angle 旋转 角度 滑块', category: '编辑', defaults: [{ key: 'r', ctrl: true, shift: true }] },
  { id: 'scale-popover', label: '缩放（悬浮胶囊）', keywords: 'scale popover percent 缩放 百分比 滑块', category: '编辑', defaults: [{ key: 's', ctrl: true, shift: true }] },
  // ---- 工具 ----（2026-10-07 只留选择；圈/滑条/转盘放置工具已删）
  { id: 'tool-select', label: '工具：选择（Select）', keywords: 'tool select 选择', category: '工具', defaults: [{ key: '1' }] },
  { id: 'tool-circle', label: '物件模式：圆圈（Circle）', keywords: 'tool circle 圆圈 物件', category: '工具', defaults: [{ key: '2' }] },
  { id: 'tool-slider', label: '物件模式：滑条（Slider）', keywords: 'tool slider 滑条 物件', category: '工具', defaults: [{ key: '3' }] },
  { id: 'tool-spinner', label: '物件模式：转盘（Spinner）', keywords: 'tool spinner 转盘 物件', category: '工具', defaults: [{ key: '4' }] },
  { id: 'new-combo', label: '物件模式：切换 New Combo', keywords: 'new combo nc 新连击 颜色', category: '工具', defaults: [{ key: 'q' }] },
  { id: 'toggle-position-grid', label: '开关网格', keywords: 'grid snap toggle 网格 开关 吸附', category: '工具', defaults: [{ key: 'g', shift: true }] },
  { id: 'cycle-grid-spacing', label: '切换网格大小', keywords: 'grid spacing size 网格 间距 大小', category: '工具', defaults: [{ key: 'g' }] },
  { id: 'toggle-distance-snap', label: '开关固定间距（DS）', keywords: 'distance snap ds toggle 固定间距 间距 吸附', category: '工具', defaults: [{ key: 't' }] },
  { id: 'live-pen', label: '直播画笔（按住临时画画，自动淡出）', keywords: 'live pen brush draw 直播 画笔 涂鸦', category: '工具', defaults: [{ key: 'b' }] },
  { id: 'live-chat', label: '直播聊天（聚焦输入框）', keywords: 'live chat message 直播 聊天 发言 弹幕 enter', category: '工具', defaults: [{ key: 'Enter' }] },
  // ---- 视图 ----
  { id: 'toggle-timing-panel', label: '开关时间点面板（红绿线）', keywords: 'timing points f6 红绿线 时间点 面板 sv bpm', category: '视图', defaults: [{ key: 'F6' }] },
  { id: 'open-difficulty', label: '切换难度（打开菜单）', keywords: 'difficulty switch open 难度 切换 菜单', category: '视图', defaults: [{ key: 'o', ctrl: true }] },
  { id: 'open-shortcuts', label: '快捷键面板', keywords: 'shortcuts keyboard 快捷键 面板', category: '视图', defaults: [{ key: '?', shift: true }] },
];

const ACTION_BY_ID = new Map(SHORTCUT_ACTIONS.map((a) => [a.id, a]));

/** 规范化键名：单字符小写；' '/'Spacebar' → 'Space'；'Esc' → 'Escape'；命名键原样。 */
export function normalizeBindingKey(raw: string): string {
  if (raw === ' ' || raw === 'Spacebar' || raw === 'Space') return 'Space';
  if (raw === 'Esc') return 'Escape';
  return raw.length === 1 ? raw.toLowerCase() : raw;
}

/** Ctrl/Cmd+<／> 表示逗号／句号键，无需 Shift；录键、冲突和显示共用别名。 */
function shortcutBindingKey(b: ShortcutBinding): string {
  const key = normalizeBindingKey(b.key);
  if ((b.ctrl || b.meta) && !b.shift && !b.alt) {
    if (key === ',') return '<';
    if (key === '.') return '>';
  }
  return key;
}

function normalizeBinding(b: ShortcutBinding): ShortcutBinding {
  const out: ShortcutBinding = { key: shortcutBindingKey(b) };
  if (b.ctrl) out.ctrl = true;
  if (b.meta) out.meta = true;
  if (b.shift) out.shift = true;
  if (b.alt) out.alt = true;
  return out;
}

/**
 * 事件键名：Alt 组合取物理键（code KeyQ → 'q'、Digit1 → '1'）——mac Option+字母的 key 是
 * 特殊字符（œ / ∑ …）；其余按 key（尊重键盘布局，Shift+/ = '?' 等），
 * Ctrl/Cmd+逗号／句号统一为 <／>。
 */
function eventKey(e: ShortcutEventLike): string {
  if (e.altKey && e.code) {
    const m = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(e.code);
    if (m) return (m[1] ?? m[2]).toLowerCase();
  }
  return shortcutBindingKey({ key: e.key, ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey, alt: e.altKey });
}

/** 面板录键：事件 → 绑定（含 Alt；Alt 组合取物理键）。 */
export function bindingFromEvent(e: ShortcutEventLike): ShortcutBinding {
  const out: ShortcutBinding = { key: eventKey(e) };
  if (e.ctrlKey) out.ctrl = true;
  if (e.metaKey) out.meta = true;
  if (e.shiftKey) out.shift = true;
  if (e.altKey) out.alt = true;
  return out;
}

/**
 * 冲突/匹配签名：ctrl 与 meta 视为同一修饰（mac 等价，与旧 matchShortcut 语义一致）。
 * 修饰键严格匹配——绑定无 shift 则按 Shift 不命中（旧宽松分支刻意收紧，
 * 显式多绑定如 Ctrl+Shift+Z 不受影响）。
 */
export function bindingSignature(b: ShortcutBinding): string {
  const mod = b.ctrl || b.meta ? 'mod' : '';
  const shift = b.shift ? 'shift' : '';
  const alt = b.alt ? 'alt' : '';
  return `${shortcutBindingKey(b)}|${mod}|${shift}|${alt}`;
}

function eventSignature(e: ShortcutEventLike): string {
  const mod = e.ctrlKey || e.metaKey ? 'mod' : '';
  const shift = e.shiftKey ? 'shift' : '';
  const alt = e.altKey ? 'alt' : '';
  return `${eventKey(e)}|${mod}|${shift}|${alt}`;
}

const SPECIAL_KEY_LABELS: Record<string, string> = {
  Space: 'Space',
  Escape: 'Esc',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
};

/** 修饰前缀：Ctrl+ / Cmd+ / Alt+ / Shift+。 */
function modifierPrefix(b: ShortcutBinding): string {
  const parts: string[] = [];
  if (b.ctrl) parts.push('Ctrl');
  if (b.meta) parts.push('Cmd');
  if (b.alt) parts.push('Alt');
  if (b.shift) parts.push('Shift');
  return parts.map((p) => `${p}+`).join('');
}

function keyLabel(key: string): string {
  const k = normalizeBindingKey(key);
  return SPECIAL_KEY_LABELS[k] ?? (k.length === 1 ? k.toUpperCase() : k);
}

/** 显示串：Ctrl+Shift+Z / Shift+W / Alt+W / Space / W / Esc。 */
export function formatBinding(b: ShortcutBinding): string {
  const parts: string[] = [];
  if (b.ctrl) parts.push('Ctrl');
  if (b.meta) parts.push('Cmd');
  if (b.alt) parts.push('Alt');
  if (b.shift) parts.push('Shift');
  parts.push(keyLabel(shortcutBindingKey(b)));
  return parts.join('+');
}

/** 多绑定显示：「Ctrl+Y / Ctrl+Shift+Z」。 */
export function formatBindings(bindings: readonly ShortcutBinding[]): string {
  return bindings.map(formatBinding).join(' / ');
}

/**
 * 一组动作的键位提示（面板 SampleSet / Additions 用）：每个动作恰一个绑定且修饰相同 →
 * 压缩为「Shift+Q/W/E/R」；否则逐个动作列出（「 · 」分隔）。
 */
export function formatBindingGroup(groups: readonly (readonly ShortcutBinding[])[]): string {
  if (groups.length === 0) return '';
  const singles = groups.every((g) => g.length === 1) ? groups.map((g) => g[0]) : null;
  if (singles && singles.every((b) => modifierPrefix(b) === modifierPrefix(singles[0]))) {
    return modifierPrefix(singles[0]) + singles.map((b) => keyLabel(shortcutBindingKey(b))).join('/');
  }
  return groups.map(formatBindings).join(' · ');
}

// ---- 持久化（§十七：osl-editor-shortcuts v1，坏数据容忍回退默认）----

export const SHORTCUTS_STORAGE_KEY = 'osl-editor-shortcuts';
export const SHORTCUTS_STORAGE_VERSION = 1;

export type ShortcutOverrides = Record<string, ShortcutBinding[]>;

export interface ShortcutStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function isValidBindingShape(v: unknown): v is ShortcutBinding {
  if (typeof v !== 'object' || v === null) return false;
  const b = v as Record<string, unknown>;
  if (typeof b.key !== 'string' || b.key.length === 0) return false;
  for (const f of ['ctrl', 'meta', 'shift', 'alt'] as const) {
    if (b[f] !== undefined && typeof b[f] !== 'boolean') return false;
  }
  return true;
}

/** 读覆盖表：任何坏数据（非 JSON / 版本不符 / 未知动作 / 畸形绑定）容忍回退，不抛错。 */
export function loadOverrides(storage: ShortcutStorageLike): ShortcutOverrides {
  let raw: string | null;
  try {
    raw = storage.getItem(SHORTCUTS_STORAGE_KEY);
  } catch {
    return {};
  }
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null) return {};
  const root = parsed as Record<string, unknown>;
  if (root.version !== SHORTCUTS_STORAGE_VERSION || typeof root.overrides !== 'object' || root.overrides === null) return {};
  const out: ShortcutOverrides = {};
  for (const [actionId, value] of Object.entries(root.overrides as Record<string, unknown>)) {
    if (!ACTION_BY_ID.has(actionId)) continue;
    if (!Array.isArray(value) || value.length === 0) continue;
    if (!value.every(isValidBindingShape)) continue;
    out[actionId] = value.map(normalizeBinding);
  }
  return out;
}

/** 写覆盖表（带版本字段；存储不可用静默忽略）。 */
export function saveOverrides(storage: ShortcutStorageLike, overrides: ShortcutOverrides): void {
  try {
    storage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify({ version: SHORTCUTS_STORAGE_VERSION, overrides }));
  } catch {
    /* 隐私模式 / 配额满：静默，功能不受影响 */
  }
}

export type SetBindingResult = { ok: true } | { ok: false; conflictWith: string };

function requireAction(id: string): ShortcutActionDef {
  const def = ACTION_BY_ID.get(id);
  if (!def) throw new Error(`unknown shortcut action: ${id}`);
  return def;
}

export class ShortcutManager {
  private overrides: ShortcutOverrides;

  constructor(overrides: ShortcutOverrides = {}) {
    this.overrides = {};
    for (const [id, bindings] of Object.entries(overrides)) {
      requireAction(id);
      if (bindings.length > 0) this.overrides[id] = bindings.map(normalizeBinding);
    }
  }

  static load(storage: ShortcutStorageLike): ShortcutManager {
    return new ShortcutManager(loadOverrides(storage));
  }

  save(storage: ShortcutStorageLike): void {
    saveOverrides(storage, this.overrides);
  }

  get actions(): readonly ShortcutActionDef[] {
    return SHORTCUT_ACTIONS;
  }

  getAction(id: string): ShortcutActionDef {
    return requireAction(id);
  }

  /** 生效绑定 = 用户覆盖 ?? 默认（只读）。 */
  getBindings(id: string): readonly ShortcutBinding[] {
    const def = requireAction(id);
    return this.overrides[id] ?? def.defaults;
  }

  isCustomized(id: string): boolean {
    requireAction(id);
    return this.overrides[id] !== undefined;
  }

  /** 冲突检查：与任何他动作（默认或覆盖）签名相同即冲突；excludeActionId 排除自身。 */
  findConflict(binding: ShortcutBinding, excludeActionId?: string): string | null {
    const sig = bindingSignature(binding);
    for (const def of SHORTCUT_ACTIONS) {
      if (def.id === excludeActionId) continue;
      const bindings = this.overrides[def.id] ?? def.defaults;
      if (bindings.some((b) => bindingSignature(b) === sig)) return def.id;
    }
    return null;
  }

  /**
   * 修改绑定（§十六）：与他动作冲突 → {ok:false, conflictWith}，不写入；
   * 与自身既有绑定相同 → ok 且不产生覆盖；binding = null → 清除覆盖恢复默认。
   */
  setBinding(id: string, binding: ShortcutBinding | null): SetBindingResult {
    const def = requireAction(id);
    if (binding === null) {
      delete this.overrides[id];
      return { ok: true };
    }
    const next = normalizeBinding(binding);
    const sig = bindingSignature(next);
    const current = this.overrides[id] ?? def.defaults;
    if (current.some((b) => bindingSignature(b) === sig)) {
      delete this.overrides[id]; // 重设回自身默认绑定 = 清除覆盖
      return { ok: true };
    }
    const conflictWith = this.findConflict(next, id);
    if (conflictWith !== null) return { ok: false, conflictWith };
    this.overrides[id] = [next];
    return { ok: true };
  }

  resetBinding(id: string): void {
    requireAction(id);
    delete this.overrides[id];
  }

  resetAll(): void {
    this.overrides = {};
  }

  /** 事件 → 动作 id（绑定表驱动；签名 = 规范化键 + ctrl/meta 合并修饰 + shift 严格匹配）。 */
  matchEvent(e: ShortcutEventLike): string | null {
    const sig = eventSignature(e);
    // 新增默认键位不得抢走旧存档的自定义绑定（例如此前已把 Q 绑定给其它动作）。
    for (const def of SHORTCUT_ACTIONS) {
      if (this.overrides[def.id]?.some((b) => bindingSignature(b) === sig)) return def.id;
    }
    for (const def of SHORTCUT_ACTIONS) {
      if (!this.overrides[def.id] && def.defaults.some((b) => bindingSignature(b) === sig)) return def.id;
    }
    return null;
  }
}

/** 面板搜索（§十五）：label / 英文别名 / 当前键位显示串（含空格分隔写法）不区分大小写命中。 */
export function filterShortcutActions(
  query: string,
  actions: readonly ShortcutActionDef[],
  getBindings: (actionId: string) => readonly ShortcutBinding[],
): ShortcutActionDef[] {
  const q = query.trim().toLowerCase();
  if (q === '') return [...actions];
  return actions.filter((a) => {
    if (a.label.toLowerCase().includes(q) || a.keywords.includes(q)) return true;
    const keys = formatBindings(getBindings(a.id)).toLowerCase();
    return keys.includes(q) || keys.replaceAll('+', ' ').includes(q);
  });
}

// ---- DOM 薄封装（输入框忽略；isSuspended 挂起；匹配到且有 handler 才 preventDefault）----

export interface EditorShortcutHandlers {
  onDelete?: () => void;
  onUndo?: () => void;
  onRedo?: () => void;
  /** Ctrl+S：立即保存。 */
  onSave?: () => void;
  onSaveCloud?: () => void;
  onTool?: (tool: 'select' | 'circle' | 'slider' | 'spinner') => void;
  /** Q（stable）：切换选中物件的 NC；无选择时设置下一个物件。模式限制由调用方处理。 */
  onToggleNewCombo?: () => boolean | void;
  onCycleGridSpacing?: () => void;
  onTogglePositionGrid?: () => void;
  onToggleDistanceSnap?: () => void;
  /** 未提供按住回调时沿用旧的画笔开关。 */
  onToggleLivePen?: () => boolean | void;
  onLivePenHoldStart?: () => boolean | void;
  onLivePenHoldEnd?: () => void;
  /** Enter：直播期间聚焦并展开右下角聊天输入框（非直播或按钮获焦时返回 false 不拦截）。 */
  onFocusLiveChat?: () => boolean | void;
  onSelectAll?: () => void;
  /** 返回 false = 没有可复制的物件 → 不 preventDefault，交还浏览器原生复制（2026-10-11）。 */
  onCopy?: () => boolean | void;
  onCut?: () => boolean | void;
  onPaste?: () => void;
  onDuplicate?: () => void;
  /** Esc：取消进行中的放置；无放置时清除选择（替换模式分级由调用方处理）。 */
  onCancel?: () => void;
  /** W/E/R：切换选中物件（或放置默认值）的 whistle/finish/clap。 */
  onToggleAddition?: (flag: 'whistle' | 'finish' | 'clap') => void;
  /**
   * Shift+Q/W/E/R：SampleSet（scope normal）设 Auto/Normal/Soft/Drum；
   * Ctrl+Q/W/E/R：Additions（scope addition）同上（桌面客户端默认 Ctrl）。
   */
  onSetBank?: (scope: 'normal' | 'addition', bank: 'auto' | 'normal' | 'soft' | 'drum') => void;
  /** Ctrl+Shift+←/→：跳到上一个 / 下一个样本点（并选中该物件、聚焦该部位）。 */
  onSeekSamplePoint?: (dir: 1 | -1) => void;
  /** Ctrl+Shift+C/V：复制/粘贴 hitsound（含滑条逐节点）。 */
  onCopyHitsound?: () => void;
  onPasteHitsound?: () => void;
  /** Space / C：播放 / 暂停。 */
  onTogglePlay?: () => void;
  /** X：停止（回到开头）。 */
  onStop?: () => void;
  /** Z：跳到第一个物件（时间轴跟随）。 */
  onJumpFirstObject?: () => void;
  /** V：跳到最后一个物件（时间轴跟随）。 */
  onJumpLastObject?: () => void;
  /** Ctrl+B：在当前时间添加书签。 */
  onAddBookmark?: () => void;
  /** Ctrl+Shift+B：移除距离当前时间最近的书签。 */
  onRemoveBookmark?: () => void;
  /** Ctrl+←/→：跳到上一个 / 下一个书签。 */
  onSeekBookmark?: (dir: 1 | -1) => void;
  /** Shift+/（?）：开合快捷键面板。 */
  onOpenShortcuts?: () => void;
  /** Ctrl+O：打开难度菜单，沿用现有的难度切换与保存流程。 */
  onOpenDifficulty?: () => void;
  /** F6：开关时间点（红绿线）面板。 */
  onToggleTimingPanel?: () => void;
  /**
   * Tab / Shift+Tab（Phase 7）：单选滑条时在节点间循环聚焦。
   * 返回 false = 未处理（无单选滑条）→ 不 preventDefault，保留 Tab 原生焦点语义。
   */
  onCycleNodeFocus?: (dir: 1 | -1) => boolean | void;
  /** 选区变换（stable 作曲菜单）：反选 / 翻转 / 旋转 / 缩放（后两者弹对话框）。 */
  onTransform?: (kind: TransformKind) => void;
}

function dispatch(actionId: string, handlers: EditorShortcutHandlers): (() => boolean | void) | undefined {
  switch (actionId) {
    case 'delete':
      return handlers.onDelete;
    case 'undo':
      return handlers.onUndo;
    case 'redo':
      return handlers.onRedo;
    case 'save':
      return handlers.onSave;
    case 'save-cloud':
      return handlers.onSaveCloud;
    case 'tool-select':
      return handlers.onTool ? () => handlers.onTool!('select') : undefined;
    case 'tool-circle':
      return handlers.onTool ? () => handlers.onTool!('circle') : undefined;
    case 'tool-slider':
      return handlers.onTool ? () => handlers.onTool!('slider') : undefined;
    case 'tool-spinner':
      return handlers.onTool ? () => handlers.onTool!('spinner') : undefined;
    case 'new-combo':
      return handlers.onToggleNewCombo;
    case 'cycle-grid-spacing':
      return handlers.onCycleGridSpacing;
    case 'toggle-position-grid':
      return handlers.onTogglePositionGrid;
    case 'toggle-distance-snap':
      return handlers.onToggleDistanceSnap;
    case 'live-pen':
      return handlers.onToggleLivePen;
    case 'live-chat':
      return handlers.onFocusLiveChat;
    case 'select-all':
      return handlers.onSelectAll;
    case 'copy':
      return handlers.onCopy;
    case 'cut':
      return handlers.onCut;
    case 'paste':
      return handlers.onPaste;
    case 'duplicate':
      return handlers.onDuplicate;
    case 'cancel':
      return handlers.onCancel;
    case 'toggle-whistle':
      return handlers.onToggleAddition ? () => handlers.onToggleAddition!('whistle') : undefined;
    case 'toggle-finish':
      return handlers.onToggleAddition ? () => handlers.onToggleAddition!('finish') : undefined;
    case 'toggle-clap':
      return handlers.onToggleAddition ? () => handlers.onToggleAddition!('clap') : undefined;
    case 'bank-auto':
      return handlers.onSetBank ? () => handlers.onSetBank!('normal', 'auto') : undefined;
    case 'bank-normal':
      return handlers.onSetBank ? () => handlers.onSetBank!('normal', 'normal') : undefined;
    case 'bank-soft':
      return handlers.onSetBank ? () => handlers.onSetBank!('normal', 'soft') : undefined;
    case 'bank-drum':
      return handlers.onSetBank ? () => handlers.onSetBank!('normal', 'drum') : undefined;
    case 'addition-bank-auto':
      return handlers.onSetBank ? () => handlers.onSetBank!('addition', 'auto') : undefined;
    case 'addition-bank-normal':
      return handlers.onSetBank ? () => handlers.onSetBank!('addition', 'normal') : undefined;
    case 'addition-bank-soft':
      return handlers.onSetBank ? () => handlers.onSetBank!('addition', 'soft') : undefined;
    case 'addition-bank-drum':
      return handlers.onSetBank ? () => handlers.onSetBank!('addition', 'drum') : undefined;
    case 'sample-point-prev':
      return handlers.onSeekSamplePoint ? () => handlers.onSeekSamplePoint!(-1) : undefined;
    case 'sample-point-next':
      return handlers.onSeekSamplePoint ? () => handlers.onSeekSamplePoint!(1) : undefined;
    case 'copy-hitsound':
      return handlers.onCopyHitsound;
    case 'paste-hitsound':
      return handlers.onPasteHitsound;
    case 'toggle-play':
      return handlers.onTogglePlay;
    case 'stop-playback':
      return handlers.onStop;
    case 'jump-first-object':
      return handlers.onJumpFirstObject;
    case 'jump-last-object':
      return handlers.onJumpLastObject;
    case 'bookmark-add':
      return handlers.onAddBookmark;
    case 'bookmark-remove':
      return handlers.onRemoveBookmark;
    case 'bookmark-prev':
      return handlers.onSeekBookmark ? () => handlers.onSeekBookmark!(-1) : undefined;
    case 'bookmark-next':
      return handlers.onSeekBookmark ? () => handlers.onSeekBookmark!(1) : undefined;
    case 'open-shortcuts':
      return handlers.onOpenShortcuts;
    case 'open-difficulty':
      return handlers.onOpenDifficulty;
    case 'toggle-timing-panel':
      return handlers.onToggleTimingPanel;
    case 'node-next':
      return handlers.onCycleNodeFocus ? () => handlers.onCycleNodeFocus!(1) : undefined;
    case 'node-prev':
      return handlers.onCycleNodeFocus ? () => handlers.onCycleNodeFocus!(-1) : undefined;
    case 'reverse-selection':
      return handlers.onTransform ? () => handlers.onTransform!('reverse') : undefined;
    case 'flip-horizontal':
      return handlers.onTransform ? () => handlers.onTransform!('flip-h') : undefined;
    case 'flip-vertical':
      return handlers.onTransform ? () => handlers.onTransform!('flip-v') : undefined;
    case 'rotate-cw90':
      return handlers.onTransform ? () => handlers.onTransform!('rotate-cw') : undefined;
    case 'rotate-ccw90':
      return handlers.onTransform ? () => handlers.onTransform!('rotate-ccw') : undefined;
    case 'rotate-popover':
      return handlers.onTransform ? () => handlers.onTransform!('rotate-popover') : undefined;
    case 'scale-popover':
      return handlers.onTransform ? () => handlers.onTransform!('scale-popover') : undefined;
    default:
      return undefined;
  }
}

/** 有文字选区时让位给浏览器原生行为的动作（Ctrl+A 始终用于编辑器全选物件，仅复制/剪切在有文字选区时让位）。 */
const NATIVE_TEXT_ACTIONS: ReadonlySet<string> = new Set(['copy', 'cut']);

/** 不是打字框的 input：复选框、单选、滑块、按钮、颜色。 */
const NON_TEXT_INPUT_TYPES: ReadonlySet<string> = new Set(['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color']);
/** 在这些控件上保留原生含义的键（勾选 / 按下 / 拖滑块）。 */
const CONTROL_NATIVE_KEYS: ReadonlySet<string> = new Set([' ', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

/**
 * 焦点所在元素是否该吞掉这次按键（不触发编辑器快捷键）。
 * 文本类输入框 / 下拉 / 可编辑区一律让给打字；复选框、滑块等只保留它们自己的原生键，
 * 其余快捷键照常——原先只要是 INPUT 就整体排除，拖过红绿线浮窗的音量滑块后 W/E/R、Space 全部失效（2026-10-11）。
 */
export function isTypingTarget(el: Pick<HTMLElement, 'tagName' | 'isContentEditable'> & { type?: string }, key: string): boolean {
  if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  if (el.tagName !== 'INPUT') return false;
  const type = (el.type ?? 'text').toLowerCase();
  if (!NON_TEXT_INPUT_TYPES.has(type)) return true;
  return CONTROL_NATIVE_KEYS.has(key);
}

/** 页面上是否有非空文字选区（target 没有 getSelection 时视为无）。 */
function hasTextSelection(target: Window): boolean {
  const sel = typeof target.getSelection === 'function' ? target.getSelection() : null;
  return !!sel && !sel.isCollapsed && sel.toString().length > 0;
}

/**
 * 挂到 window；输入框/可编辑区域内不触发；isSuspended() = true 时全局挂起
 * （快捷键面板打开期间，仅面板内捕获）。匹配到动作且注册了 handler 才 preventDefault
 * （Space 由此防页面滚动）；handler 返回 false 视为未处理、不 preventDefault
 * （Tab 节点聚焦在无单选滑条时保留原生焦点遍历语义）。按住不放的 repeat 事件：
 * 非 repeatable 动作只 preventDefault 不再执行（lazer e.Repeat）。返回解绑函数。
 */
export function attachEditorShortcuts(
  target: Window,
  manager: ShortcutManager,
  handlers: EditorShortcutHandlers,
  options: { isSuspended?: () => boolean } = {},
): () => void {
  let heldLivePen: {
    key: string; code: string; ctrl: boolean; shift: boolean; alt: boolean; meta: boolean;
  } | null = null;

  const releaseLivePen = () => {
    if (!heldLivePen) return;
    heldLivePen = null;
    handlers.onLivePenHoldEnd?.();
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (!heldLivePen) return;
    if (
      (heldLivePen.code && e.code === heldLivePen.code) ||
      normalizeBindingKey(e.key) === heldLivePen.key ||
      (heldLivePen.ctrl && !e.ctrlKey) || (heldLivePen.shift && !e.shiftKey) ||
      (heldLivePen.alt && !e.altKey) || (heldLivePen.meta && !e.metaKey)
    ) releaseLivePen();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (options.isSuspended?.()) return;
    const el = e.target as HTMLElement | null;
    if (el && isTypingTarget(el, e.key)) return;
    const action = manager.matchEvent(e);
    if (!action) return;
    // 页面上选中了文字（如导入报告里的警告）：Ctrl+C / X / A 交还浏览器原生文字操作（2026-10-11 交互审查）。
    if (NATIVE_TEXT_ACTIONS.has(action) && hasTextSelection(target)) return;
    if (action === 'live-pen' && handlers.onLivePenHoldStart) {
      if (e.repeat) {
        e.preventDefault();
        return;
      }
      const res = handlers.onLivePenHoldStart();
      if (res !== false) {
        e.preventDefault();
        if (handlers.onLivePenHoldEnd) {
          heldLivePen = {
            key: normalizeBindingKey(e.key), code: e.code || '',
            ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey,
          };
        }
      }
      return;
    }
    const handler = dispatch(action, handlers);
    if (!handler) return;
    if (e.repeat && !requireAction(action).repeatable) {
      e.preventDefault();
      return;
    }
    if (handler() !== false) e.preventDefault();
  };
  target.addEventListener('keydown', onKeyDown);
  target.addEventListener('keyup', onKeyUp, true);
  target.addEventListener('blur', releaseLivePen);
  return () => {
    target.removeEventListener('keydown', onKeyDown);
    target.removeEventListener('keyup', onKeyUp, true);
    target.removeEventListener('blur', releaseLivePen);
    releaseLivePen();
  };
}

let sharedManager: ShortcutManager | null = null;
const shortcutChangeListeners = new Set<() => void>();

/** 全局共享 ShortcutManager 单例（供桌面端全局弹窗与 EditorView 同步键位）。 */
export function getSharedShortcutManager(): ShortcutManager {
  if (!sharedManager) {
    const storage = typeof window !== 'undefined' ? window.localStorage : undefined;
    sharedManager = storage ? ShortcutManager.load(storage) : new ShortcutManager();
  }
  return sharedManager;
}

export function subscribeShortcutChanges(listener: () => void): () => void {
  shortcutChangeListeners.add(listener);
  return () => {
    shortcutChangeListeners.delete(listener);
  };
}

export function notifyShortcutChanges(): void {
  for (const listener of [...shortcutChangeListeners]) {
    try {
      listener();
    } catch {
      /* ignore individual listener errors */
    }
  }
}
