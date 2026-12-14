import { describe, expect, it } from 'vitest';
import { parseDraftNumber } from '@/editor/draftNumber';

describe('提交式数字输入框的草稿解析（2026-10-11 交互审查）', () => {
  it('数字取整提交', () => {
    expect(parseDraftNumber('3')).toBe(3);
    expect(parseDraftNumber('13')).toBe(13);
    expect(parseDraftNumber('2.7')).toBe(2);
    expect(parseDraftNumber('-3')).toBe(-3);
  });
  it('空白 / 非数字不提交（失焦恢复原值）', () => {
    expect(parseDraftNumber('')).toBeNull();
    expect(parseDraftNumber('  ')).toBeNull();
    expect(parseDraftNumber('abc')).toBeNull();
  });
});
