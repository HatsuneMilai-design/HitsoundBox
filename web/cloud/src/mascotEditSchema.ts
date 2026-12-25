/**
 * mascotEditSchema.ts — 校验并清洗 DeepSeek 返回的「十云改图追问」与「结构化 .osu 修改提案」。
 */

const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__',
]);

const METADATA_FIELDS = new Set([
  'title',
  'titleUnicode',
  'artist',
  'artistUnicode',
  'creator',
  'source',
  'tags',
]);

const GENERAL_FIELDS = new Set([
  'audioLeadIn',
  'previewTime',
  'stackLeniency',
  'sampleSet',
  'sampleVolume',
  'countdown',
  'letterboxInBreaks',
  'widescreenStoryboard',
  'epilepsyWarning',
  'samplesMatchPlaybackRate',
]);

const VALID_SNAP_DIVISORS = new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 12, 16]);

export interface ValidatedClarificationOption {
  id: string;
  label: string;
  detail?: string;
  recommended?: boolean;
}

export interface ValidatedClarificationRequest {
  question: string;
  options: ValidatedClarificationOption[];
  multiSelect?: boolean;
  allowCustomInput?: boolean;
  contextHint?: string;
}

export type ValidatedTargetDiffs = 'current' | 'all' | 'other' | string[];

export type ValidatedObjectSelector =
  | { kind: 'selected' }
  | { kind: 'ids'; ids: string[] }
  | { kind: 'time_range'; startMs: number; endMs: number; objectKinds?: ('circle' | 'slider' | 'spinner')[] }
  | { kind: 'nearest'; timeMs: number; objectKinds?: ('circle' | 'slider' | 'spinner')[] }
  | { kind: 'all'; objectKinds?: ('circle' | 'slider' | 'spinner')[] };

export interface ValidatedEditProposal {
  id: string;
  title: string;
  summary: string[];
  warnings?: string[];
  operations: Record<string, unknown>[];
}

function cleanSingleLine(raw: unknown, maxLen = 200): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code === 13 || code === 10) {
      out += ' ';
      continue;
    }
    if (code < 32 || code === 127) continue;
    out += raw[i];
  }
  return out.trim();
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  for (const key of Object.keys(v as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) return false;
  }
  return true;
}

function finiteNumber(v: unknown): number | null {
  if (typeof v === 'string') {
    const text = v.trim();
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/u.test(text)) return null;
    v = Number(text);
  }
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function hasForbiddenEditKey(raw: Record<string, unknown>): boolean {
  const pending: object[] = [raw];
  const seen = new WeakSet<object>();
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    for (const [key, value] of Object.entries(current)) {
      if (FORBIDDEN_KEYS.has(key.toLowerCase())) return true;
      if (value && typeof value === 'object') pending.push(value);
    }
  }
  return false;
}

function describeUnknown(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || v === null || v === undefined) return String(v);
  try {
    return JSON.stringify(v) ?? typeof v;
  } catch {
    return typeof v;
  }
}

function clampNum(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function parseOptionalBoolean(v: unknown): boolean | 'invalid' | undefined {
  if (v === undefined) return undefined;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const lower = v.trim().toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
  }
  return 'invalid';
}

function parseRgbTuple(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const r = finiteNumber(v[0]);
  const g = finiteNumber(v[1]);
  const b = finiteNumber(v[2]);
  if (r === null || g === null || b === null) return null;
  return [
    Math.round(clampNum(r, 0, 255)),
    Math.round(clampNum(g, 0, 255)),
    Math.round(clampNum(b, 0, 255)),
  ];
}

function parseTargetDiffs(raw: unknown): ValidatedTargetDiffs | null {
  if (raw === 'current' || raw === 'all' || raw === 'other') return raw;
  if (Array.isArray(raw)) {
    const list = raw.map((x) => cleanSingleLine(x, 120)).filter(Boolean).slice(0, 24);
    return list.length > 0 ? list : null;
  }
  return null;
}

function parseObjectKinds(raw: unknown): ('circle' | 'slider' | 'spinner')[] | 'invalid' | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) return 'invalid';
  if (raw.length === 0) return undefined;
  const out: ('circle' | 'slider' | 'spinner')[] = [];
  for (const item of raw) {
    if ((item === 'circle' || item === 'slider' || item === 'spinner') && !out.includes(item)) {
      out.push(item);
    }
  }
  return out.length > 0 ? out : 'invalid';
}

function parseObjectSelector(raw: unknown): ValidatedObjectSelector | null {
  if (raw === 'selected' || raw === 'current') return { kind: 'selected' };
  if (raw === 'all') return { kind: 'all' };
  if (!isPlainRecord(raw)) return null;
  const kind = raw.kind ?? raw.type;
  const objectKinds = parseObjectKinds(raw.objectKinds);
  if (objectKinds === 'invalid') return null;
  if (kind === 'selected') return { kind: 'selected' };
  if (kind === 'all') return { kind: 'all', ...(objectKinds ? { objectKinds } : {}) };
  if (kind === 'ids') {
    const rawIds = raw.ids ?? raw.objectIds;
    if (!Array.isArray(rawIds)) return null;
    const ids = rawIds.map((id) => cleanSingleLine(id, 80)).filter(Boolean).slice(0, 128);
    return ids.length > 0 ? { kind: 'ids', ids } : null;
  }
  if (kind === 'time_range') {
    const startMs = finiteNumber(raw.startMs ?? raw.start);
    const endMs = finiteNumber(raw.endMs ?? raw.end);
    if (startMs === null || endMs === null) return null;
    return {
      kind: 'time_range',
      startMs: clampNum(startMs, -60_000, 3_600_000),
      endMs: clampNum(endMs, -60_000, 3_600_000),
      ...(objectKinds ? { objectKinds } : {}),
    };
  }
  if (kind === 'nearest') {
    const timeMs = finiteNumber(raw.timeMs ?? raw.time);
    if (timeMs === null) return null;
    return {
      kind: 'nearest',
      timeMs: clampNum(timeMs, -60_000, 3_600_000),
      ...(objectKinds ? { objectKinds } : {}),
    };
  }
  return null;
}

const VALID_SAMPLE_BANK_CHOICES = new Set(['auto', 'normal', 'soft', 'drum']);
const VALID_SAMPLE_SETS = new Set(['normal', 'soft', 'drum']);

function parseHitSoundPatch(raw: unknown): { whistle?: boolean; finish?: boolean; clap?: boolean } | null {
  if (!isPlainRecord(raw)) return null;
  const out: { whistle?: boolean; finish?: boolean; clap?: boolean } = {};
  if (typeof raw.whistle === 'boolean') out.whistle = raw.whistle;
  if (typeof raw.finish === 'boolean') out.finish = raw.finish;
  if (typeof raw.clap === 'boolean') out.clap = raw.clap;
  return Object.keys(out).length > 0 ? out : null;
}

export function validateClarificationArgs(
  raw: unknown,
): { ok: true; value: ValidatedClarificationRequest } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) return { ok: false, error: '追问参数必须是对象' };
  const question = cleanSingleLine(raw.question, 160);
  if (!question) return { ok: false, error: 'question 不能为空' };
  if (!Array.isArray(raw.options) || raw.options.length < 2 || raw.options.length > 5) {
    return { ok: false, error: 'options 必须包含 2 到 5 个选项' };
  }

  const options: ValidatedClarificationOption[] = [];
  const seenIds = new Set<string>();
  let recommendedAssigned = false;

  for (let i = 0; i < raw.options.length; i++) {
    const item = raw.options[i];
    if (!isPlainRecord(item)) return { ok: false, error: `options[${i}] 格式无效` };
    const id = cleanSingleLine(item.id, 40) || `opt_${i + 1}`;
    const label = cleanSingleLine(item.label, 60);
    if (!label) return { ok: false, error: `options[${i}].label 不能为空` };
    if (seenIds.has(id)) return { ok: false, error: `重复的选项 id: ${id}` };
    seenIds.add(id);
    const detail = cleanSingleLine(item.detail, 100);
    const isRec = item.recommended === true && !recommendedAssigned;
    if (isRec) recommendedAssigned = true;
    options.push({
      id,
      label,
      ...(detail ? { detail } : {}),
      ...(isRec ? { recommended: true } : {}),
    });
  }

  const contextHint = cleanSingleLine(raw.contextHint, 120);
  return {
    ok: true,
    value: {
      question,
      options,
      ...(raw.multiSelect === true ? { multiSelect: true } : {}),
      allowCustomInput: raw.allowCustomInput !== false,
      ...(contextHint ? { contextHint } : {}),
    },
  };
}

export function validateEditProposalArgs(
  raw: unknown,
): { ok: true; value: ValidatedEditProposal } | { ok: false; error: string } {
  if (!isPlainRecord(raw)) return { ok: false, error: '修改提案必须是对象' };
  if (hasForbiddenEditKey(raw)) return { ok: false, error: '修改提案包含禁止的字段名' };
  const title = cleanSingleLine(raw.title, 80);
  if (!title) return { ok: false, error: 'title 不能为空' };
  const rawSummary = typeof raw.summary === 'string' ? [raw.summary] : raw.summary;
  if (!Array.isArray(rawSummary) || rawSummary.length === 0) {
    return { ok: false, error: 'summary 至少包含 1 条中文变更说明' };
  }
  const summary = rawSummary.map((s) => cleanSingleLine(s, 140)).filter(Boolean).slice(0, 8);
  if (summary.length === 0) return { ok: false, error: 'summary 不能为空' };

  const warnings = Array.isArray(raw.warnings)
    ? raw.warnings.map((w) => cleanSingleLine(w, 140)).filter(Boolean).slice(0, 6)
    : undefined;

  if (!Array.isArray(raw.operations) || raw.operations.length === 0 || raw.operations.length > 20) {
    return { ok: false, error: 'operations 必须包含 1 到 20 条操作' };
  }

  const operations: Record<string, unknown>[] = [];

  for (let i = 0; i < raw.operations.length; i++) {
    const item = raw.operations[i];
    if (!isPlainRecord(item)) return { ok: false, error: `operations[${i}] 格式无效` };
    const rawOp = item.op ?? item.type ?? item.operation ?? item.opType;
    const op = typeof rawOp === 'string' ? rawOp.trim() : rawOp;
    const sourceDifficulty = cleanSingleLine(item.sourceDifficulty, 100);

    if (op === 'sync_colours') {
      const targetDifficulties = parseTargetDiffs(item.targetDifficulties);
      if (!targetDifficulties) return { ok: false, error: `operations[${i}] 缺少有效的 targetDifficulties` };
      const comboColours = Array.isArray(item.comboColours)
        ? item.comboColours.map(parseRgbTuple).filter((c): c is [number, number, number] => c !== null).slice(0, 8)
        : undefined;
      if (item.comboColours !== undefined && (!comboColours || comboColours.length === 0)) {
        return { ok: false, error: `operations[${i}].comboColours 格式无效` };
      }
      let sliderTrackOverride: [number, number, number] | null | undefined;
      if (item.sliderTrackOverride === null) {
        sliderTrackOverride = null;
      } else if (item.sliderTrackOverride !== undefined) {
        const parsed = parseRgbTuple(item.sliderTrackOverride);
        if (!parsed) return { ok: false, error: `operations[${i}].sliderTrackOverride 格式无效` };
        sliderTrackOverride = parsed;
      }
      let sliderBorder: [number, number, number] | null | undefined;
      if (item.sliderBorder === null) {
        sliderBorder = null;
      } else if (item.sliderBorder !== undefined) {
        const parsed = parseRgbTuple(item.sliderBorder);
        if (!parsed) return { ok: false, error: `operations[${i}].sliderBorder 格式无效` };
        sliderBorder = parsed;
      }
      const includeSliderColours = parseOptionalBoolean(item.includeSliderColours);
      if (includeSliderColours === 'invalid') {
        return { ok: false, error: `operations[${i}].includeSliderColours 必须是布尔值` };
      }
      operations.push({
        op,
        ...(sourceDifficulty ? { sourceDifficulty } : {}),
        targetDifficulties,
        ...(comboColours ? { comboColours } : {}),
        ...(sliderTrackOverride !== undefined ? { sliderTrackOverride } : {}),
        ...(sliderBorder !== undefined ? { sliderBorder } : {}),
        ...(includeSliderColours !== undefined ? { includeSliderColours } : {}),
      });
      continue;
    }

    if (op === 'sync_metadata') {
      const targetDifficulties = parseTargetDiffs(item.targetDifficulties);
      if (!targetDifficulties) return { ok: false, error: `operations[${i}] 缺少有效的 targetDifficulties` };
      const fields = Array.isArray(item.fields)
        ? item.fields.filter((f): f is string => typeof f === 'string' && METADATA_FIELDS.has(f))
        : [];
      if (fields.length === 0) return { ok: false, error: `operations[${i}].fields 不能为空` };
      let overrides: Record<string, string> | undefined;
      if (item.overrides !== undefined) {
        if (!isPlainRecord(item.overrides)) return { ok: false, error: `operations[${i}].overrides 无效` };
        overrides = {};
        for (const [k, v] of Object.entries(item.overrides)) {
          if (METADATA_FIELDS.has(k) && typeof v === 'string') {
            overrides[k] = cleanSingleLine(v, k === 'tags' ? 1000 : 200);
          }
        }
      }
      operations.push({
        op,
        ...(sourceDifficulty ? { sourceDifficulty } : {}),
        targetDifficulties,
        fields,
        ...(overrides ? { overrides } : {}),
      });
      continue;
    }

    if (op === 'sync_general') {
      const targetDifficulties = parseTargetDiffs(item.targetDifficulties);
      if (!targetDifficulties) return { ok: false, error: `operations[${i}] 缺少有效的 targetDifficulties` };
      const fields = Array.isArray(item.fields)
        ? item.fields.filter((f): f is string => typeof f === 'string' && GENERAL_FIELDS.has(f))
        : [];
      if (fields.length === 0) return { ok: false, error: `operations[${i}].fields 不能为空` };
      let overrides: Record<string, number | string | boolean> | undefined;
      if (item.overrides !== undefined) {
        if (!isPlainRecord(item.overrides)) return { ok: false, error: `operations[${i}].overrides 无效` };
        overrides = {};
        for (const [k, v] of Object.entries(item.overrides)) {
          if (!GENERAL_FIELDS.has(k)) continue;
          if (typeof v === 'number' && Number.isFinite(v)) overrides[k] = v;
          else if (typeof v === 'boolean') overrides[k] = v;
          else if (typeof v === 'string') overrides[k] = cleanSingleLine(v, 40);
        }
      }
      operations.push({
        op,
        ...(sourceDifficulty ? { sourceDifficulty } : {}),
        targetDifficulties,
        fields,
        ...(overrides ? { overrides } : {}),
      });
      continue;
    }

    if (op === 'sync_background') {
      const targetDifficulties = parseTargetDiffs(item.targetDifficulties);
      if (!targetDifficulties) return { ok: false, error: `operations[${i}] 缺少有效的 targetDifficulties` };
      if (item.backgroundFilename !== undefined && typeof item.backgroundFilename !== 'string') {
        return { ok: false, error: `operations[${i}].backgroundFilename 必须是字符串` };
      }
      const bg = item.backgroundFilename !== undefined ? cleanSingleLine(item.backgroundFilename, 260) : undefined;
      operations.push({
        op,
        ...(sourceDifficulty ? { sourceDifficulty } : {}),
        targetDifficulties,
        ...(bg !== undefined ? { backgroundFilename: bg } : {}),
      });
      continue;
    }

    if (op === 'copy_hitsounds') {
      const targetDifficulties = parseTargetDiffs(item.targetDifficulties);
      if (!targetDifficulties) return { ok: false, error: `operations[${i}] 缺少有效的 targetDifficulties` };
      const tol = finiteNumber(item.timeToleranceMs);
      const includeTimingPoints = parseOptionalBoolean(item.includeTimingPoints);
      const includeObjects = parseOptionalBoolean(item.includeObjects);
      const overwriteExisting = parseOptionalBoolean(item.overwriteExisting);
      if (includeTimingPoints === 'invalid' || includeObjects === 'invalid' || overwriteExisting === 'invalid') {
        return { ok: false, error: `operations[${i}] 的布尔选项必须是 true 或 false` };
      }
      operations.push({
        op,
        ...(sourceDifficulty ? { sourceDifficulty } : {}),
        targetDifficulties,
        includeTimingPoints: includeTimingPoints !== false,
        includeObjects: includeObjects !== false,
        overwriteExisting: overwriteExisting === true,
        ...(tol !== null ? { timeToleranceMs: clampNum(tol, 1, 10) } : {}),
      });
      continue;
    }

    if (op === 'fix_issues') {
      const rawKinds = Array.isArray(item.issueKinds) ? item.issueKinds : [];
      if (rawKinds.includes('offscreen_objects')) {
        return {
          ok: false,
          error: `operations[${i}].issueKinds 仅支持 overlapping_green_lines（十云不支持自动移动出界物件）`,
        };
      }
      const kinds = rawKinds.filter((k): k is 'overlapping_green_lines' => k === 'overlapping_green_lines');
      if (kinds.length === 0) {
        return {
          ok: false,
          error: `operations[${i}].issueKinds 仅支持 overlapping_green_lines（十云不支持自动移动出界物件）`,
        };
      }
      operations.push({ op, issueKinds: kinds, targetDifficulties: 'current' });
      continue;
    }

    if (op === 'snap_objects') {
      const targetDifficulties =
        item.targetDifficulties !== undefined ? parseTargetDiffs(item.targetDifficulties) : 'current';
      if (!targetDifficulties) {
        return { ok: false, error: `operations[${i}] 缺少有效的 targetDifficulties` };
      }
      let target: ValidatedObjectSelector | undefined;
      if (item.target !== undefined) {
        const parsedTarget = parseObjectSelector(item.target);
        if (!parsedTarget) return { ok: false, error: `operations[${i}].target 无效` };
        target = parsedTarget;
      }
      let divisors: number[] | undefined;
      if (item.divisors !== undefined) {
        if (!Array.isArray(item.divisors)) return { ok: false, error: `operations[${i}].divisors 必须是数组` };
        divisors = [
          ...new Set(
            item.divisors
              .map((v) => finiteNumber(v))
              .filter((v): v is number => v !== null && VALID_SNAP_DIVISORS.has(Math.round(v)))
              .map((v) => Math.round(v)),
          ),
        ]
          .sort((a, b) => a - b)
          .slice(0, 11);
        if (divisors.length === 0) return { ok: false, error: `operations[${i}].divisors 没有合法细分` };
      }
      const tol = finiteNumber(item.toleranceMs);
      const includeSliderTails = parseOptionalBoolean(item.includeSliderTails);
      const includeSpinnerEnds = parseOptionalBoolean(item.includeSpinnerEnds);
      if (includeSliderTails === 'invalid' || includeSpinnerEnds === 'invalid') {
        return { ok: false, error: `operations[${i}] 的 includeSliderTails/includeSpinnerEnds 必须是布尔值` };
      }
      operations.push({
        op,
        targetDifficulties,
        ...(target ? { target } : {}),
        ...(divisors ? { divisors } : {}),
        ...(tol !== null ? { toleranceMs: clampNum(tol, 1, 10) } : {}),
        ...(includeSliderTails !== undefined ? { includeSliderTails } : {}),
        ...(includeSpinnerEnds !== undefined ? { includeSpinnerEnds } : {}),
      });
      continue;
    }

    if (op === 'edit_objects') {
      const target = parseObjectSelector(item.target);
      if (!target) return { ok: false, error: `operations[${i}].target 无效` };
      if (
        item.timeMs !== undefined ||
        item.time !== undefined ||
        item.timeDeltaMs !== undefined ||
        item.endTimeMs !== undefined ||
        item.endTime !== undefined ||
        item.endTimeDeltaMs !== undefined ||
        item.x !== undefined ||
        item.y !== undefined ||
        item.newCombo !== undefined
      ) {
        return {
          ok: false,
          error: `operations[${i}] edit_objects 仅支持修改物件音效（hitSound/normalSet/additionSet/volume/customIndex/sliderNodeIndex），不支持修改物件时间、坐标或 NewCombo`,
        };
      }
      const volume = finiteNumber(item.volume);
      const customIndex = finiteNumber(item.customIndex);
      const sliderNodeIndex = finiteNumber(item.sliderNodeIndex);
      const hitSound = item.hitSound !== undefined ? parseHitSoundPatch(item.hitSound) : undefined;
      const normalSet =
        typeof item.normalSet === 'string' && VALID_SAMPLE_BANK_CHOICES.has(item.normalSet)
          ? item.normalSet
          : undefined;
      const additionSet =
        typeof item.additionSet === 'string' && VALID_SAMPLE_BANK_CHOICES.has(item.additionSet)
          ? item.additionSet
          : undefined;
      const hasAnyPatch =
        (hitSound !== null && hitSound !== undefined) ||
        normalSet !== undefined ||
        additionSet !== undefined ||
        volume !== null ||
        customIndex !== null;
      if (!hasAnyPatch) {
        return { ok: false, error: `operations[${i}] edit_objects 至少需要提供一个音效修改字段` };
      }
      operations.push({
        op,
        target,
        ...(hitSound ? { hitSound } : {}),
        ...(normalSet ? { normalSet } : {}),
        ...(additionSet ? { additionSet } : {}),
        ...(volume !== null ? { volume: Math.round(clampNum(volume, 0, 100)) } : {}),
        ...(customIndex !== null ? { customIndex: Math.round(clampNum(customIndex, 0, 100)) } : {}),
        ...(sliderNodeIndex !== null ? { sliderNodeIndex: Math.round(clampNum(sliderNodeIndex, 0, 16)) } : {}),
      });
      continue;
    }

    if (op === 'edit_timing_points') {
      const action = item.action;
      if (action !== 'upsert_green' && action !== 'upsert_red' && action !== 'delete') {
        return { ok: false, error: `operations[${i}].action 必须是 upsert_green | upsert_red | delete` };
      }
      const timeMs = finiteNumber(item.timeMs ?? item.time);
      if (timeMs === null) return { ok: false, error: `operations[${i}].timeMs 必须是有效毫秒数` };
      const timeToleranceMs = finiteNumber(item.timeToleranceMs);
      const sv = finiteNumber(item.sv);
      const bpm = finiteNumber(item.bpm);
      const meter = finiteNumber(item.meter);
      const sampleIndex = finiteNumber(item.sampleIndex);
      const volume = finiteNumber(item.volume);
      const sampleSet =
        typeof item.sampleSet === 'string' && VALID_SAMPLE_SETS.has(item.sampleSet) ? item.sampleSet : undefined;
      let lineKind: 'green' | 'red' | 'all' | undefined;
      if (item.lineKind !== undefined) {
        if (item.lineKind !== 'green' && item.lineKind !== 'red' && item.lineKind !== 'all') {
          return { ok: false, error: `operations[${i}].lineKind 必须是 green | red | all` };
        }
        lineKind = item.lineKind;
      }
      operations.push({
        op,
        action,
        ...(lineKind ? { lineKind } : {}),
        timeMs: Math.round(clampNum(timeMs, -60_000, 3_600_000)),
        ...(timeToleranceMs !== null ? { timeToleranceMs: clampNum(timeToleranceMs, 1, 10) } : {}),
        ...(sv !== null ? { sv: clampNum(sv, 0.1, 10) } : {}),
        ...(bpm !== null ? { bpm: clampNum(bpm, 20, 1000) } : {}),
        ...(meter !== null ? { meter: Math.round(clampNum(meter, 1, 16)) } : {}),
        ...(sampleSet ? { sampleSet } : {}),
        ...(sampleIndex !== null ? { sampleIndex: Math.round(clampNum(sampleIndex, 0, 100)) } : {}),
        ...(volume !== null ? { volume: Math.round(clampNum(volume, 5, 100)) } : {}),
        ...(typeof item.kiai === 'boolean' ? { kiai: item.kiai } : {}),
      });
      continue;
    }

    return {
      ok: false,
      error: `operations[${i}] 操作类型无效（收到: ${describeUnknown(rawOp)}）。请使用 "op" 字段，合法值: sync_colours | sync_metadata | sync_general | sync_background | copy_hitsounds | fix_issues | snap_objects | edit_objects | edit_timing_points`,
    };
  }

  return {
    ok: true,
    value: {
      id: cleanSingleLine(raw.id, 60) || `prop_${Date.now().toString(36)}`,
      title,
      summary,
      ...(warnings && warnings.length > 0 ? { warnings } : {}),
      operations,
    },
  };
}
