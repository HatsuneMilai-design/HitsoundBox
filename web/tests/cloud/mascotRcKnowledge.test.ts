import { describe, expect, it } from 'vitest';
import {
  filterActiveRcRules,
  getRcRuleById,
  RC_ALL_RULES,
  RC_CATEGORIES,
  RC_MANIFEST,
  searchRcKnowledge,
  type RcRule,
} from '../../cloud/src/mascotRcKnowledge';

describe('osu!standard RC + MapsetVerifier 模块化知识库', () => {
  it('manifest 与全部分类 JSON 规则 schema 完整、ID 唯一、字段有效', () => {
    expect(RC_MANIFEST.schemaVersion).toBe(1);
    expect(RC_MANIFEST.mode).toBe('osu!standard');
    expect(RC_MANIFEST.lastReviewed).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(RC_MANIFEST.sources.length).toBeGreaterThanOrEqual(2);

    expect(RC_ALL_RULES.length).toBeGreaterThanOrEqual(25);
    const ids = new Set<string>();
    const coveredCats = new Set<string>();

    for (const rule of RC_ALL_RULES) {
      expect(rule.id).toMatch(/^[a-z0-9-]+$/);
      expect(ids.has(rule.id)).toBe(false);
      ids.add(rule.id);

      expect(RC_CATEGORIES).toContain(rule.category);
      coveredCats.add(rule.category);
      expect(['Problem', 'Warning', 'Minor', 'Info']).toContain(rule.severity);
      expect(rule.title.trim().length).toBeGreaterThan(2);
      expect(rule.mvCheck.trim().length).toBeGreaterThan(2);
      expect(rule.keywords.length).toBeGreaterThanOrEqual(3);
      expect(rule.summary.trim().length).toBeGreaterThan(10);
      expect(rule.details.trim().length).toBeGreaterThan(10);
      expect(rule.mvExample.trim().length).toBeGreaterThan(5);
      expect(rule.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(rule.source.trim().length).toBeGreaterThan(3);
    }

    for (const cat of RC_CATEGORIES) {
      expect(coveredCats.has(cat)).toBe(true);
    }
  });

  it('支持中英文关键词检索 STD RC（Spread/Audio/Resources/Timing/Compose/MV）并过滤 deprecated 规则', () => {
    const spreadHits = searchRcKnowledge({ query: 'drain time 3:30 最低难度 spread' });
    expect(spreadHits.matchedCategory).toBe('Spread');
    expect(spreadHits.rules.some((r) => r.id === 'rc-std-spread-drain-time')).toBe(true);

    const bitrateHits = searchRcKnowledge({ query: '192 kbps 码率' });
    expect(bitrateHits.rules.some((r) => r.id === 'rc-audio-bitrate-limits')).toBe(true);

    const offscreenHits = searchRcKnowledge({ query: '4:3 offscreen 超屏', category: 'Compose' });
    expect(offscreenHits.rules.some((r) => r.id === 'rc-std-compose-offscreen')).toBe(true);

    const mvHits = searchRcKnowledge({ query: 'MapsetVerifier Problem Warning 报告格式' });
    expect(mvHits.rules.some((r) => r.id === 'mv-severity-levels')).toBe(true);

    expect(getRcRuleById('rc-std-compose-spinner')?.severity).toBe('Problem');

    const sampleRules: RcRule[] = [
      ...RC_ALL_RULES.slice(0, 2),
      { ...RC_ALL_RULES[0], id: 'legacy-deprecated-rule', title: '废弃旧规则', deprecated: true },
    ];
    expect(filterActiveRcRules(sampleRules).some((r) => r.id === 'legacy-deprecated-rule')).toBe(false);
    expect(getRcRuleById('legacy-deprecated-rule', sampleRules)).toBeUndefined();

    const noHit = searchRcKnowledge({ query: 'zzzzxyz12345' });
    expect(noHit.matched).toBe(false);
    expect(noHit.rules).toEqual([]);
  });
});
