import manifestData from './knowledge/rc/manifest.json';
import audioRules from './knowledge/rc/rules/audio.json';
import beatmapsetRules from './knowledge/rc/rules/beatmapset.json';
import composeRules from './knowledge/rc/rules/compose.json';
import generalRules from './knowledge/rc/rules/general.json';
import hitsoundsRules from './knowledge/rc/rules/hitsounds.json';
import mapsetVerifierRules from './knowledge/rc/rules/mapset-verifier.json';
import metadataRules from './knowledge/rc/rules/metadata.json';
import resourcesRules from './knowledge/rc/rules/resources.json';
import settingsRules from './knowledge/rc/rules/settings.json';
import spreadRules from './knowledge/rc/rules/spread.json';
import timingRules from './knowledge/rc/rules/timing.json';

export type RcCategory =
  | 'General'
  | 'Beatmapset'
  | 'Audio'
  | 'Resources'
  | 'Metadata'
  | 'Spread'
  | 'Settings'
  | 'Timing'
  | 'HitSounds'
  | 'Compose'
  | 'MapsetVerifier';

export type RcSeverity = 'Problem' | 'Warning' | 'Minor' | 'Info';

export interface RcRule {
  id: string;
  category: RcCategory;
  title: string;
  severity: RcSeverity;
  mvCheck: string;
  keywords: string[];
  summary: string;
  details: string;
  mvExample: string;
  updatedAt: string;
  source: string;
  deprecated?: boolean;
}

export interface RcManifest {
  schemaVersion: number;
  mode: string;
  lastReviewed: string;
  sources: Array<{ name: string; url: string }>;
}

export const RC_MANIFEST: RcManifest = manifestData as RcManifest;

export const RC_CATEGORIES: readonly RcCategory[] = [
  'General',
  'Beatmapset',
  'Audio',
  'Resources',
  'Metadata',
  'Spread',
  'Settings',
  'Timing',
  'HitSounds',
  'Compose',
  'MapsetVerifier',
];

const RAW_RULE_GROUPS: readonly (readonly RcRule[])[] = [
  generalRules as RcRule[],
  beatmapsetRules as RcRule[],
  audioRules as RcRule[],
  resourcesRules as RcRule[],
  metadataRules as RcRule[],
  spreadRules as RcRule[],
  settingsRules as RcRule[],
  timingRules as RcRule[],
  hitsoundsRules as RcRule[],
  composeRules as RcRule[],
  mapsetVerifierRules as RcRule[],
];

/** 全部未废弃的现行 osu!standard RC 与 MapsetVerifier 规则。 */
export const RC_ALL_RULES: readonly RcRule[] = filterActiveRcRules(RAW_RULE_GROUPS.flat());

export function filterActiveRcRules(rules: readonly RcRule[]): RcRule[] {
  return rules.filter((rule) => rule.deprecated !== true);
}

const CATEGORY_ALIASES: readonly [RcCategory, readonly string[]][] = [
  ['General', ['general', '通用', '总则', '版权', 'cup', 'nsfw', 'bn']],
  ['Beatmapset', ['beatmapset', '图集', 'unused', '多余', '难度名', 'gd', '30秒']],
  ['Audio', ['audio', '音频', '码率', 'bitrate', 'lead', 'preview', '192', '208', '静音']],
  ['Resources', ['resources', '资源', '背景', 'bg', '视频', 'video', 'storyboard', 'osb', '皮肤']],
  ['Metadata', ['metadata', '元数据', '罗马音', 'unicode', 'tags', 'source', '不一致']],
  ['Spread', ['spread', '分布', '难度分布', 'drain', '梯度', '3:30', '4:15', '5:00']],
  ['Settings', ['settings', '参数', 'cs', 'ar', 'od', 'hp', 'stack', 'combo', 'colour', 'tick']],
  ['Timing', ['timing', '时间轴', '红线', '绿线', 'bpm', 'offset', 'kiai', 'sv', '拍号']],
  ['HitSounds', ['hitsounds', 'hitsound', 'hs', '音效', '采样', '5%', '静音', '反馈', 'delay']],
  ['Compose', ['compose', '构图', '超屏', 'offscreen', '重叠', 'overlap', 'unsnapped', '转盘', 'spinner', '滑条']],
  ['MapsetVerifier', ['mapsetverifier', 'mv', 'verifier', '审图', '报告', '严重度', 'problem', 'warning', 'minor']],
];

function resolveCategoryHint(rawCategory?: string | null): RcCategory | null {
  if (!rawCategory) return null;
  const clean = rawCategory.trim().toLowerCase();
  if (!clean) return null;
  for (const cat of RC_CATEGORIES) {
    if (cat.toLowerCase() === clean) return cat;
  }
  for (const [cat, aliases] of CATEGORY_ALIASES) {
    if (aliases.some((alias) => clean.includes(alias))) return cat;
  }
  return null;
}

export function getRcRuleById(id: string, rules: readonly RcRule[] = RC_ALL_RULES): RcRule | undefined {
  return filterActiveRcRules(rules).find((rule) => rule.id === id);
}

export function searchRcKnowledge(
  params: {
    query?: string;
    category?: string;
    limit?: number;
  },
  rules: readonly RcRule[] = RC_ALL_RULES,
): {
  mode: string;
  lastReviewed: string;
  totalRules: number;
  matchedCategory: RcCategory | null;
  rules: RcRule[];
} {
  const activeRules = filterActiveRcRules(rules);
  const queryRaw = typeof params.query === 'string' ? params.query.trim().toLowerCase() : '';
  const limit = Math.max(1, Math.min(12, Math.floor(params.limit ?? 6)));
  const explicitCategory = resolveCategoryHint(params.category);
  const inferredCategory = explicitCategory ?? resolveCategoryHint(queryRaw);

  const tokens = queryRaw
    .split(/[\s,，。、/|:：;；?？!！()（）【】]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 || /^[0-9]+$/.test(t));

  let pool = activeRules;
  if (explicitCategory) {
    pool = activeRules.filter((r) => r.category === explicitCategory);
  }

  const scored = pool.map((rule) => {
    let score = 0;
    const titleLower = rule.title.toLowerCase();
    const summaryLower = rule.summary.toLowerCase();
    const detailsLower = rule.details.toLowerCase();
    const mvCheckLower = rule.mvCheck.toLowerCase();
    const keywordsLower = rule.keywords.map((k) => k.toLowerCase());

    if (inferredCategory && rule.category === inferredCategory) score += 8;
    if (queryRaw && titleLower.includes(queryRaw)) score += 12;
    if (queryRaw && mvCheckLower.includes(queryRaw)) score += 10;

    for (const kw of keywordsLower) {
      if (queryRaw && queryRaw.includes(kw)) score += 7;
      for (const tk of tokens) {
        if (kw === tk) score += 8;
        else if (kw.includes(tk) || tk.includes(kw)) score += 4;
      }
    }

    for (const tk of tokens) {
      if (titleLower.includes(tk)) score += 6;
      if (mvCheckLower.includes(tk)) score += 5;
      if (summaryLower.includes(tk)) score += 3;
      if (detailsLower.includes(tk)) score += 2;
    }

    if (!queryRaw && explicitCategory && rule.category === explicitCategory) {
      score += 5;
    }

    return { rule, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const sevOrder: Record<RcSeverity, number> = { Problem: 3, Warning: 2, Minor: 1, Info: 0 };
    return sevOrder[b.rule.severity] - sevOrder[a.rule.severity];
  });

  const hits = scored.filter((item) => item.score > 0).slice(0, limit).map((item) => item.rule);
  const fallback =
    hits.length > 0
      ? hits
      : (explicitCategory
          ? pool
          : activeRules.filter((r) => r.category === 'MapsetVerifier' || r.severity === 'Problem')
        ).slice(0, limit);

  return {
    mode: RC_MANIFEST.mode,
    lastReviewed: RC_MANIFEST.lastReviewed,
    totalRules: activeRules.length,
    matchedCategory: explicitCategory ?? inferredCategory,
    rules: fallback,
  };
}
