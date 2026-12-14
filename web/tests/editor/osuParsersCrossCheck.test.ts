// Phase 8：旁路校验——我们的 serialize 输出用第三方 osu-parsers（npm 生态参考实现）
// 再解析，关键计数与首末物件时间应与自研 parser 的模型一致（交叉验证格式正确性）。
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BeatmapDecoder } from 'osu-parsers';
import { parseOsu } from '@/editor/import/osuParser';
import { serializeOsu } from '@/editor/export/osuWriter';

const FIXTURES_DIR = join(__dirname, 'fixtures');
// v128 源文件坐标精度在 v14 写出时截断属预期（见 osuRoundTrip），旁路对比仍可做。
const FIXTURES = readdirSync(FIXTURES_DIR).filter((f) => f.endsWith('.osu'));

describe('osu-parsers 旁路校验（serialize 输出再解析）', () => {
  for (const name of FIXTURES) {
    it(name, () => {
      const text = readFileSync(join(FIXTURES_DIR, name), 'utf8');
      const ours = parseOsu(text);
      const out = serializeOsu(ours.data);

      // 第三方解析我们的导出（格式合法性证明）。
      const theirs = new BeatmapDecoder().decodeFromString(out);

      // 物件数与首末时间一致（osu-parsers 同样会做 newCombo/排序等 ppy 语义）。
      expect(theirs.hitObjects.length).toBe(ours.data.hitObjects.length);
      if (ours.data.hitObjects.length > 0) {
        const oursFirst = ours.data.hitObjects[0];
        const oursLast = ours.data.hitObjects[ours.data.hitObjects.length - 1];
        expect(theirs.hitObjects[0].startTime).toBeCloseTo(oursFirst.time, 5);
        expect(theirs.hitObjects[theirs.hitObjects.length - 1].startTime).toBeCloseTo(oursLast.time, 5);
      }

      // 红线计数一致（osu-parsers 的控制点模型；坏行保留在文本中但其解析应跳过）。
      const ourReds = ours.data.timingPoints.filter((r) => r.uninherited).length;
      expect(theirs.controlPoints.timingPoints.length).toBe(ourReds);

      // 模式应为 std。
      expect(theirs.general.mode ?? theirs.mode ?? 0).toBe(0);
    });
  }
});
