import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { compareTimingPoints } from '@/editor/beatmap/controlPoints';
import { serializeOsu } from '@/editor/export/osuWriter';
import { parseOsu } from '@/editor/import/osuParser';
import { buildTimingListItems } from '@/editor/timing/timingPanelModel';

it.each(['omit-barline-control-points.osu', 'overlapping-control-points.osu'])(
  'keeps the timing panel and both serialized passes in the same order for %s', name => {
    const source = readFileSync(join(__dirname, '../../../web/tests/editor/fixtures', name), 'utf8');
    const original = parseOsu(source).data;
    const expected = [...original.timingPoints].sort(compareTimingPoints);
    const out1 = serializeOsu(original);
    const parsed = parseOsu(out1).data;
    const out2 = serializeOsu(parsed);
    expect(out2).toBe(out1);
    expect(parsed.timingPoints.map(row => ({ ...row, id: undefined })))
      .toEqual(expected.map(row => ({ ...row, id: undefined })));
    expect(buildTimingListItems(original.timingPoints, 'all').map(item => item.row)).toEqual(expected);
  },
);
