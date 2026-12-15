// 「功能」菜单开关的本机存储（2026-10-08）：与布局分开存（「重置布局」不动功能开关）；
// 右键快速加音效默认关（用户定）；坏数据 / 存储不可用 → 默认值，不抛错。

import { describe, expect, it } from 'vitest';
import { DEFAULT_FEATURE_PREFS, FEATURE_PREFS_KEY, loadFeaturePrefs, saveFeaturePrefs } from '@/editor/featurePrefs';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    data,
  };
}

describe('功能开关存储', () => {
  it('默认：右键快速加音效关闭', () => {
    expect(DEFAULT_FEATURE_PREFS).toEqual({ quickHitsound: false, instantTimelineSeek: false });
    expect(loadFeaturePrefs(memoryStorage())).toEqual({ quickHitsound: false, instantTimelineSeek: false });
  });

  it('保存后读回', () => {
    const s = memoryStorage();
    saveFeaturePrefs({ quickHitsound: true, instantTimelineSeek: true }, s);
    expect(s.data.has(FEATURE_PREFS_KEY)).toBe(true);
    expect(loadFeaturePrefs(s)).toEqual({ quickHitsound: true, instantTimelineSeek: true });
  });

  it.each([
    '{"quickHitsound":true}',
    '{"quickHitsound":true,"instantTimelineSeek":"yes"}',
  ])('缺少或无效的瞬间跳转偏好回退到默认值：%s', (raw) => {
    expect(loadFeaturePrefs(memoryStorage({ [FEATURE_PREFS_KEY]: raw }))).toEqual({
      quickHitsound: true,
      instantTimelineSeek: false,
    });
  });

  it('坏数据 / 字段类型不对 → 默认值', () => {
    expect(loadFeaturePrefs(memoryStorage({ [FEATURE_PREFS_KEY]: '{oops' }))).toEqual(DEFAULT_FEATURE_PREFS);
    expect(loadFeaturePrefs(memoryStorage({ [FEATURE_PREFS_KEY]: '{"quickHitsound":"yes"}' }))).toEqual(DEFAULT_FEATURE_PREFS);
    expect(loadFeaturePrefs(memoryStorage({ [FEATURE_PREFS_KEY]: 'null' }))).toEqual(DEFAULT_FEATURE_PREFS);
  });

  it('存储不可用（无痕模式抛错 / 缺省）→ 读默认值、写静默', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(loadFeaturePrefs(broken)).toEqual(DEFAULT_FEATURE_PREFS);
    expect(() => saveFeaturePrefs({ quickHitsound: true, instantTimelineSeek: true }, broken)).not.toThrow();
    expect(loadFeaturePrefs(undefined)).toEqual(DEFAULT_FEATURE_PREFS);
  });
});
