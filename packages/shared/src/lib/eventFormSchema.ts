/**
 * eventFormSchema.ts — Google Forms 风格的通用活动表单 Schema、模板、校验与 CSV 导出（双端与云端共用）。
 * 保持零运行时依赖与纯结构类型，可直接被 Cloudflare Worker 与浏览器/桌面端共同引入。
 */

export interface LegacyEventConfigLike {
  description?: string | null;
  qqGroup?: string | null;
  qqGroupNote?: string | null;
  requireQq?: boolean | null;
  deadlineAt?: number | null;
  maxPerUser?: number | null;
}

export interface ExportableSubmissionLike {
  id: string;
  sourceType: 'link' | 'osz' | 'form';
  title: string | null;
  osuUrl: string | null;
  qqNumber: string | null;
  note: string;
  formAnswers?: EventFormAnswers | null;
  status: string;
  createdAt: number;
  submitter: { osuId: number; username: string };
}

export type EventFormBlockType =
  | 'text_notice'
  | 'info_card'
  | 'short_text'
  | 'long_text'
  | 'single_choice'
  | 'multi_choice'
  | 'checkbox_confirm'
  | 'beatmap';

export interface EventFormBlockBase {
  id: string;
  type: EventFormBlockType;
  title: string;
  description: string;
}

export interface TextNoticeBlock extends EventFormBlockBase {
  type: 'text_notice';
}

export interface InfoCardBlock extends EventFormBlockBase {
  type: 'info_card';
  content: string;
  copyable: boolean;
}

export interface ShortTextBlock extends EventFormBlockBase {
  type: 'short_text';
  placeholder: string;
  required: boolean;
  maxLength: number;
}

export interface LongTextBlock extends EventFormBlockBase {
  type: 'long_text';
  placeholder: string;
  required: boolean;
  maxLength: number;
}

export interface SingleChoiceBlock extends EventFormBlockBase {
  type: 'single_choice';
  options: string[];
  required: boolean;
}

export interface MultiChoiceBlock extends EventFormBlockBase {
  type: 'multi_choice';
  options: string[];
  required: boolean;
}

export interface CheckboxConfirmBlock extends EventFormBlockBase {
  type: 'checkbox_confirm';
  checkLabel: string;
  required: boolean;
}

export interface BeatmapBlock extends EventFormBlockBase {
  type: 'beatmap';
  allowLink: boolean;
  allowOsz: boolean;
  required: boolean;
}

export type EventFormBlock =
  | TextNoticeBlock
  | InfoCardBlock
  | ShortTextBlock
  | LongTextBlock
  | SingleChoiceBlock
  | MultiChoiceBlock
  | CheckboxConfirmBlock
  | BeatmapBlock;

export interface EventFormSchema {
  version: 1;
  enableReview: boolean;
  hasDeadline: boolean;
  hasLimit: boolean;
  blocks: EventFormBlock[];
}

export type EventFormAnswerValue = string | string[] | boolean;
export type EventFormAnswers = Record<string, EventFormAnswerValue>;

export const EVENT_FORM_MAX_BLOCKS = 40;
export const EVENT_FORM_MAX_OPTIONS = 30;
export const EVENT_FORM_MAX_JSON_BYTES = 64 * 1024;
export const EVENT_FORM_BLOCK_TYPES: readonly EventFormBlockType[] = [
  'text_notice',
  'info_card',
  'short_text',
  'long_text',
  'single_choice',
  'multi_choice',
  'checkbox_confirm',
  'beatmap',
];

export const EVENT_FORM_BLOCK_META: Record<
  EventFormBlockType,
  { label: string; category: 'display' | 'input' | 'special'; description: string }
> = {
  text_notice: { label: '说明文字', category: 'display', description: '纯展示标题与多行说明文本' },
  info_card: { label: '信息展示卡', category: 'display', description: '突出展示信息并可选一键复制' },
  short_text: { label: '单行文本', category: 'input', description: '收集简短文本、链接、账号等' },
  long_text: { label: '多行文本', category: 'input', description: '收集详细说明、自我介绍或备注' },
  single_choice: { label: '单选题', category: 'input', description: '自定义选项，用户选择一项' },
  multi_choice: { label: '多选题', category: 'input', description: '自定义选项，用户可选择多项' },
  checkbox_confirm: { label: '勾选确认', category: 'input', description: '规则确认或同意声明勾选框' },
  beatmap: { label: '谱面投稿', category: 'special', description: '支持 osu! 链接或 .osz 上传' },
};

const BLOCK_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

let fallbackIdCounter = 0;
function makeBlockId(prefix = 'blk'): string {
  const g = typeof globalThis !== 'undefined' ? (globalThis as { crypto?: Crypto }) : undefined;
  if (g?.crypto && typeof g.crypto.randomUUID === 'function') {
    return `${prefix}_${g.crypto.randomUUID().slice(0, 8)}`;
  }
  fallbackIdCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${fallbackIdCounter}`;
}

export function createBlock(type: EventFormBlockType, id?: string): EventFormBlock {
  const blockId = id && BLOCK_ID_RE.test(id) ? id : makeBlockId(type);
  switch (type) {
    case 'text_notice':
      return { id: blockId, type, title: '说明标题', description: '' };
    case 'info_card':
      return { id: blockId, type, title: '参考信息', description: '', content: '', copyable: true };
    case 'short_text':
      return {
        id: blockId,
        type,
        title: '单行文本问题',
        description: '',
        placeholder: '',
        required: false,
        maxLength: 200,
      };
    case 'long_text':
      return {
        id: blockId,
        type,
        title: '多行文本问题',
        description: '',
        placeholder: '',
        required: false,
        maxLength: 1000,
      };
    case 'single_choice':
      return {
        id: blockId,
        type,
        title: '单选题',
        description: '',
        options: ['选项 1', '选项 2'],
        required: false,
      };
    case 'multi_choice':
      return {
        id: blockId,
        type,
        title: '多选题',
        description: '',
        options: ['选项 1', '选项 2'],
        required: false,
      };
    case 'checkbox_confirm':
      return {
        id: blockId,
        type,
        title: '确认项',
        description: '',
        checkLabel: '我已阅读并确认上述说明',
        required: true,
      };
    case 'beatmap':
      return {
        id: blockId,
        type,
        title: '谱面投稿',
        description: '支持提交 osu! 谱面链接或上传 .osz 压缩包',
        allowLink: true,
        allowOsz: true,
        required: true,
      };
  }
}

export function createEmptyFormSchema(): EventFormSchema {
  return {
    version: 1,
    enableReview: false,
    hasDeadline: false,
    hasLimit: false,
    blocks: [],
  };
}

export function createBeatmapReviewTemplate(): EventFormSchema {
  return {
    version: 1,
    enableReview: true,
    hasDeadline: true,
    hasLimit: true,
    blocks: [
      {
        id: makeBlockId('info'),
        type: 'info_card',
        title: '活动参考信息',
        description: '可选填交流方式、群号、参考链接等，支持用户一键复制',
        content: '',
        copyable: true,
      },
      {
        id: makeBlockId('beatmap'),
        type: 'beatmap',
        title: '谱面投稿',
        description: '支持提交 osu! 谱面链接或上传 .osz 压缩包',
        allowLink: true,
        allowOsz: true,
        required: true,
      },
      {
        id: makeBlockId('note'),
        type: 'long_text',
        title: '补充说明',
        description: '可简要说明谱面特色或需要重点审核的部分',
        placeholder: '选填',
        required: false,
        maxLength: 500,
      },
      {
        id: makeBlockId('confirm'),
        type: 'checkbox_confirm',
        title: '提交前确认',
        description: '',
        checkLabel: '我已阅读活动规则并确认提交内容符合要求',
        required: true,
      },
    ],
  };
}

export function createSignupFormTemplate(): EventFormSchema {
  return {
    version: 1,
    enableReview: false,
    hasDeadline: true,
    hasLimit: true,
    blocks: [
      {
        id: makeBlockId('notice'),
        type: 'text_notice',
        title: '填写须知',
        description: '请按顺序填写以下信息，提交后可在文章内查看自己的记录。',
      },
      {
        id: makeBlockId('contact'),
        type: 'short_text',
        title: '联系方式 / 昵称',
        description: '',
        placeholder: '请输入你的联系方式或常用昵称',
        required: true,
        maxLength: 100,
      },
      {
        id: makeBlockId('choice'),
        type: 'single_choice',
        title: '参与意向',
        description: '',
        options: ['正式参赛', '观赛 / 帮忙', '待定'],
        required: true,
      },
      {
        id: makeBlockId('remark'),
        type: 'long_text',
        title: '备注',
        description: '',
        placeholder: '选填',
        required: false,
        maxLength: 500,
      },
    ],
  };
}

/**
 * 将历史谱面审核活动配置无损转换为通用表单 Schema，不丢失旧信息且支持继续自由增删。
 */
export function legacyConfigToFormSchema(
  config: LegacyEventConfigLike | null | undefined,
): EventFormSchema {
  const blocks: EventFormBlock[] = [];
  const group = (config?.qqGroup ?? '').trim();
  const groupNote = (config?.qqGroupNote ?? '').trim();
  if (group) {
    blocks.push({
      id: 'legacy_info',
      type: 'info_card',
      title: '活动交流信息',
      description: groupNote,
      content: group,
      copyable: true,
    });
  }
  blocks.push({
    id: 'legacy_beatmap',
    type: 'beatmap',
    title: '谱面投稿',
    description: '支持提交 osu! 谱面链接或上传 .osz 压缩包',
    allowLink: true,
    allowOsz: true,
    required: true,
  });
  const requireQq = config?.requireQq ?? true;
  if (requireQq) {
    blocks.push({
      id: 'legacy_confirm',
      type: 'checkbox_confirm',
      title: '参与确认',
      description: group ? `请确认已加入：${group}` : '',
      checkLabel: '我已确认满足参与条件并已加入活动群',
      required: true,
    });
    blocks.push({
      id: 'legacy_qq',
      type: 'short_text',
      title: '群内联系账号（QQ）',
      description: '仅管理员、审核员与你本人可见',
      placeholder: '请输入 5~15 位 QQ 号',
      required: true,
      maxLength: 32,
    });
  } else {
    blocks.push({
      id: 'legacy_qq',
      type: 'short_text',
      title: '联系方式（选填）',
      description: '仅管理员、审核员与你本人可见',
      placeholder: '选填，方便审核员联系你',
      required: false,
      maxLength: 64,
    });
  }
  blocks.push({
    id: 'legacy_note',
    type: 'long_text',
    title: '备注说明',
    description: '',
    placeholder: '可简要说明投稿内容或需要重点检查的部分',
    required: false,
    maxLength: 500,
  });

  return {
    version: 1,
    enableReview: true,
    hasDeadline: Boolean(config?.deadlineAt),
    hasLimit: true,
    blocks,
  };
}

export function isDuplicateLegacyNoticeBlock(
  block: EventFormBlock,
  configDescription: string | null | undefined,
): boolean {
  if (block.type !== 'text_notice' || block.id !== 'legacy_notice' || block.title.trim() !== '活动说明') return false;
  const topDesc = (configDescription ?? '').trim();
  const blockDesc = block.description.trim();
  return Boolean(topDesc) && topDesc === blockDesc;
}

export function stripDuplicateLegacyNotice(
  schema: EventFormSchema,
  configDescription: string | null | undefined,
): EventFormSchema {
  if (!schema.blocks.some((b) => isDuplicateLegacyNoticeBlock(b, configDescription))) {
    return schema;
  }
  return {
    ...schema,
    blocks: schema.blocks.filter((b) => !isDuplicateLegacyNoticeBlock(b, configDescription)),
  };
}

export function getBeatmapBlock(schema: EventFormSchema): BeatmapBlock | null {
  return schema.blocks.find((b): b is BeatmapBlock => b.type === 'beatmap') ?? null;
}

export function hasBeatmapBlock(schema: EventFormSchema): boolean {
  return schema.blocks.some((b) => b.type === 'beatmap');
}

export function isInputBlock(block: EventFormBlock): boolean {
  return (
    block.type === 'short_text' ||
    block.type === 'long_text' ||
    block.type === 'single_choice' ||
    block.type === 'multi_choice' ||
    block.type === 'checkbox_confirm'
  );
}

export function isDisplayBlock(block: EventFormBlock): boolean {
  return block.type === 'text_notice' || block.type === 'info_card';
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function normalizeString(v: unknown, maxLen: number, fieldName: string): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new Error(`${fieldName} 必须是文本`);
  if (v.length > maxLen) throw new Error(`${fieldName} 不能超过 ${maxLen} 字`);
  return v;
}

function normalizeChoiceOptions(raw: unknown, fieldName: string): string[] {
  if (!Array.isArray(raw)) throw new Error(`${fieldName} 选项必须是列表`);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') throw new Error(`${fieldName} 存在无效选项`);
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > 120) throw new Error(`${fieldName} 单个选项不能超过 120 字`);
    if (seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length > EVENT_FORM_MAX_OPTIONS) {
      throw new Error(`${fieldName} 最多支持 ${EVENT_FORM_MAX_OPTIONS} 个选项`);
    }
  }
  if (!out.length) throw new Error(`${fieldName} 至少需要保留一个有效选项`);
  return out;
}

export function validateAndNormalizeFormSchema(raw: unknown): EventFormSchema {
  if (!isPlainObject(raw)) throw new Error('表单配置格式无效');
  if (raw.version !== undefined && raw.version !== 1) throw new Error('不支持的表单版本');
  if (raw.enableReview !== undefined && typeof raw.enableReview !== 'boolean') {
    throw new Error('审核开关必须是布尔值');
  }
  if (raw.hasDeadline !== undefined && typeof raw.hasDeadline !== 'boolean') {
    throw new Error('截止时间开关必须是布尔值');
  }
  if (raw.hasLimit !== undefined && typeof raw.hasLimit !== 'boolean') {
    throw new Error('提交上限开关必须是布尔值');
  }
  if (!Array.isArray(raw.blocks)) throw new Error('表单模块列表必须是数组');
  if (raw.blocks.length > EVENT_FORM_MAX_BLOCKS) {
    throw new Error(`最多支持添加 ${EVENT_FORM_MAX_BLOCKS} 个模块`);
  }

  const seenIds = new Set<string>();
  let beatmapCount = 0;
  const blocks: EventFormBlock[] = [];

  for (let i = 0; i < raw.blocks.length; i += 1) {
    const item = raw.blocks[i];
    if (!isPlainObject(item)) throw new Error(`第 ${i + 1} 个模块格式无效`);
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!BLOCK_ID_RE.test(id)) throw new Error(`第 ${i + 1} 个模块 ID 无效`);
    if (seenIds.has(id)) throw new Error(`模块 ID 重复：${id}`);
    seenIds.add(id);

    const type = item.type as EventFormBlockType;
    if (!EVENT_FORM_BLOCK_TYPES.includes(type)) {
      throw new Error(`第 ${i + 1} 个模块类型不支持`);
    }

    const label = `第 ${i + 1} 个模块`;
    const title = normalizeString(item.title, 120, `${label}标题`).trim();
    const descLimit = type === 'text_notice' ? 4000 : 2000;
    const description = normalizeString(item.description, descLimit, `${label}说明`);

    switch (type) {
      case 'text_notice':
        blocks.push({ id, type, title, description });
        break;
      case 'info_card':
        blocks.push({
          id,
          type,
          title,
          description,
          content: normalizeString(item.content, 1000, `${label}内容`),
          copyable: item.copyable !== false,
        });
        break;
      case 'short_text': {
        const rawMax = Number(item.maxLength ?? 200);
        const maxLength = Number.isFinite(rawMax)
          ? Math.max(1, Math.min(500, Math.round(rawMax)))
          : 200;
        blocks.push({
          id,
          type,
          title,
          description,
          placeholder: normalizeString(item.placeholder, 200, `${label}占位提示`),
          required: Boolean(item.required),
          maxLength,
        });
        break;
      }
      case 'long_text': {
        const rawMax = Number(item.maxLength ?? 1000);
        const maxLength = Number.isFinite(rawMax)
          ? Math.max(1, Math.min(4000, Math.round(rawMax)))
          : 1000;
        blocks.push({
          id,
          type,
          title,
          description,
          placeholder: normalizeString(item.placeholder, 200, `${label}占位提示`),
          required: Boolean(item.required),
          maxLength,
        });
        break;
      }
      case 'single_choice':
      case 'multi_choice':
        blocks.push({
          id,
          type,
          title,
          description,
          options: normalizeChoiceOptions(item.options, label),
          required: Boolean(item.required),
        });
        break;
      case 'checkbox_confirm': {
        const checkLabel = normalizeString(item.checkLabel, 200, `${label}确认文案`).trim();
        blocks.push({
          id,
          type,
          title,
          description,
          checkLabel: checkLabel || '我已阅读并确认',
          required: Boolean(item.required),
        });
        break;
      }
      case 'beatmap': {
        beatmapCount += 1;
        if (beatmapCount > 1) throw new Error('每个表单最多包含一个谱面投稿模块');
        const allowLink = item.allowLink !== false;
        const allowOsz = item.allowOsz !== false;
        if (!allowLink && !allowOsz) {
          throw new Error('谱面投稿模块至少需要允许一种提交方式（链接或 .osz）');
        }
        blocks.push({
          id,
          type,
          title: title || '谱面投稿',
          description,
          allowLink,
          allowOsz,
          required: item.required !== false,
        });
        break;
      }
    }
  }

  const normalized: EventFormSchema = {
    version: 1,
    enableReview: Boolean(raw.enableReview),
    hasDeadline: Boolean(raw.hasDeadline),
    hasLimit: Boolean(raw.hasLimit),
    blocks,
  };
  if (JSON.stringify(normalized).length > EVENT_FORM_MAX_JSON_BYTES) {
    throw new Error('表单配置体积过大，请适当精简模块或说明文字');
  }
  return normalized;
}

export function validateAndNormalizeFormAnswers(
  schema: EventFormSchema,
  raw: unknown,
): EventFormAnswers {
  const input = raw === undefined || raw === null ? {} : raw;
  if (!isPlainObject(input)) throw new Error('提交的表单数据格式无效');
  const answers: EventFormAnswers = {};

  for (const block of schema.blocks) {
    if (!isInputBlock(block)) continue;
    const val = input[block.id];
    const displayName = block.title || EVENT_FORM_BLOCK_META[block.type].label;

    switch (block.type) {
      case 'short_text':
      case 'long_text': {
        if (val !== undefined && val !== null && typeof val !== 'string') {
          throw new Error(`「${displayName}」格式无效`);
        }
        const text = typeof val === 'string' ? val.trim() : '';
        if (block.required && !text) throw new Error(`请填写「${displayName}」`);
        if (text.length > block.maxLength) {
          throw new Error(`「${displayName}」不能超过 ${block.maxLength} 字`);
        }
        if (text) answers[block.id] = text;
        break;
      }
      case 'single_choice': {
        if (val !== undefined && val !== null && typeof val !== 'string') {
          throw new Error(`「${displayName}」格式无效`);
        }
        const selected = typeof val === 'string' ? val.trim() : '';
        if (block.required && !selected) throw new Error(`请选择「${displayName}」`);
        if (selected && !block.options.includes(selected)) {
          throw new Error(`「${displayName}」的选项无效`);
        }
        if (selected) answers[block.id] = selected;
        break;
      }
      case 'multi_choice': {
        if (val !== undefined && val !== null && !Array.isArray(val)) {
          throw new Error(`「${displayName}」格式无效`);
        }
        const arr = Array.isArray(val) ? val : [];
        const deduped: string[] = [];
        const seen = new Set<string>();
        for (const item of arr) {
          if (typeof item !== 'string') throw new Error(`「${displayName}」存在无效选项`);
          const trimmed = item.trim();
          if (!block.options.includes(trimmed)) {
            throw new Error(`「${displayName}」包含未配置的选项`);
          }
          if (!seen.has(trimmed)) {
            seen.add(trimmed);
            deduped.push(trimmed);
          }
        }
        if (block.required && !deduped.length) throw new Error(`请至少选择一项「${displayName}」`);
        if (deduped.length) answers[block.id] = deduped;
        break;
      }
      case 'checkbox_confirm': {
        if (val !== undefined && val !== null && typeof val !== 'boolean') {
          throw new Error(`「${displayName}」格式无效`);
        }
        const checked = val === true;
        if (block.required && !checked) throw new Error(`请先勾选「${displayName}」`);
        if (checked) answers[block.id] = true;
        break;
      }
    }
  }

  return answers;
}

export function deriveFormSubmissionTitle(
  _schema: EventFormSchema,
  _answers: EventFormAnswers,
  fallback: string,
): string {
  // Never copy user-supplied form answers (which may contain contact info) into the public submission title.
  const base = (fallback || '').trim();
  return base ? `${base.slice(0, 60)} 的提交` : '表单提交';
}

export interface SubmissionAnswerDisplayItem {
  key: string;
  label: string;
  value: string;
  copyable: boolean;
  fullWidth: boolean;
}

export function isCopyableContactBlock(
  block: EventFormBlock | null | undefined,
  key: string,
): boolean {
  if (key === 'legacy_qq') return true;
  if (block) {
    return block.type === 'short_text' && /qq|联系|账号|uid/i.test(block.title);
  }
  return false;
}

export function buildSubmissionAnswerItems(
  inputBlocks: EventFormBlock[],
  sub: { formAnswers?: EventFormAnswers | null; qqNumber?: string | null; note?: string | null },
): SubmissionAnswerDisplayItem[] {
  const entries: SubmissionAnswerDisplayItem[] = [];
  const seen = new Set<string>();
  const answers = sub.formAnswers ?? null;

  if (answers) {
    for (const block of inputBlocks) {
      const raw = answers[block.id];
      if (raw === undefined || raw === '' || (Array.isArray(raw) && raw.length === 0)) continue;
      if (block.type === 'checkbox_confirm' && block.required && raw === true) {
        seen.add(block.id);
        continue;
      }
      const value = formatFormAnswerValue(raw);
      if (!value) continue;
      seen.add(block.id);
      entries.push({
        key: block.id,
        label: block.title || EVENT_FORM_BLOCK_META[block.type].label,
        value,
        copyable: isCopyableContactBlock(block, block.id),
        fullWidth: block.type === 'long_text',
      });
    }
    for (const [k, v] of Object.entries(answers)) {
      if (seen.has(k)) continue;
      const formatted = formatFormAnswerValue(v);
      if (!formatted) continue;
      seen.add(k);
      entries.push({
        key: k,
        label: k,
        value: formatted,
        copyable: isCopyableContactBlock(null, k),
        fullWidth: k === 'legacy_note',
      });
    }
  }

  const legacyQq = (sub.qqNumber ?? '').trim();
  if (legacyQq && !seen.has('legacy_qq')) {
    const qqBlock = inputBlocks.find((b) => b.id === 'legacy_qq');
    entries.push({
      key: 'legacy_qq',
      label: qqBlock?.title || '群内联系账号（QQ）',
      value: legacyQq,
      copyable: true,
      fullWidth: false,
    });
  }

  const legacyNote = (sub.note ?? '').trim();
  if (legacyNote && !seen.has('legacy_note')) {
    const noteBlock = inputBlocks.find((b) => b.id === 'legacy_note');
    entries.push({
      key: 'legacy_note',
      label: noteBlock?.title || '备注说明',
      value: legacyNote,
      copyable: false,
      fullWidth: true,
    });
  }

  return entries;
}

export function formatFormAnswerValue(value: EventFormAnswerValue | undefined): string {
  if (value === undefined) return '';
  if (typeof value === 'boolean') return value ? '已确认' : '未确认';
  if (Array.isArray(value)) return value.join('、');
  return value;
}

function escapeCsvCell(raw: string): string {
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

const CSV_STATUS_LABELS: Record<string, string> = {
  pending: '待审核',
  approved: '已通过',
  rejected: '未通过',
};

const CSV_SOURCE_LABELS: Record<string, string> = {
  link: '谱面链接',
  osz: '.osz 上传',
  form: '表单提交',
};

export function exportSubmissionsToCsv(
  schema: EventFormSchema,
  submissions: ExportableSubmissionLike[],
): string {
  const inputBlocks = schema.blocks.filter(isInputBlock);
  const includeLegacyQq = submissions.some((s) => Boolean(s.qqNumber));
  const includeNote = submissions.some((s) => Boolean(s.note));

  const headers: string[] = [
    '提交ID',
    '提交时间',
    '提交者',
    'osu! ID',
    '状态',
    '类型',
    '标题',
    '谱面链接',
    ...(includeLegacyQq ? ['QQ 号'] : []),
    ...(includeNote ? ['备注'] : []),
    ...inputBlocks.map((b) => b.title || EVENT_FORM_BLOCK_META[b.type].label),
  ];

  const rows: string[][] = submissions.map((s) => {
    const answers = s.formAnswers ?? {};
    const timeStr = Number.isFinite(s.createdAt)
      ? new Date(s.createdAt).toLocaleString('zh-CN', { hour12: false })
      : '';
    return [
      s.id,
      timeStr,
      s.submitter.username,
      String(s.submitter.osuId),
      CSV_STATUS_LABELS[s.status] ?? s.status,
      CSV_SOURCE_LABELS[s.sourceType] ?? s.sourceType,
      s.title ?? '',
      s.osuUrl ?? '',
      ...(includeLegacyQq ? [s.qqNumber ?? ''] : []),
      ...(includeNote ? [s.note ?? ''] : []),
      ...inputBlocks.map((b) => formatFormAnswerValue(answers[b.id])),
    ];
  });

  return (
    '\uFEFF' +
    [headers, ...rows].map((row) => row.map((cell) => escapeCsvCell(String(cell))).join(',')).join('\r\n')
  );
}

export function formSchemasEqual(
  a: EventFormSchema | null | undefined,
  b: EventFormSchema | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
