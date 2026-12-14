import { describe, expect, it } from 'vitest';
import { formatAccuracy } from '../src/lib/formatAccuracy';

describe('个人资料准确率：osu! 比率转换成两位小数百分比', () => {
  it.each([
    [0.99, '99.00%'],
    [0.987654, '98.77%'],
    [0.9219, '92.19%'], // osu! UserStatistics 官方示例
    [0.0099, '0.99%'], // 真正不足 1% 的准确率
    [0, '0.00%'],
    [1, '100.00%'],
  ])('%s 显示为 %s', (accuracy, expected) => {
    expect(formatAccuracy(accuracy)).toBe(expected);
  });

  it.each([null, undefined])('缺少统计数据 %s 时不显示准确率', (accuracy) => {
    expect(formatAccuracy(accuracy)).toBeNull();
  });
});
