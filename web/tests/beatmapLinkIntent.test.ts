import { beforeEach, describe, expect, it } from 'vitest';
import { clearBeatmapEditorIntent, getBeatmapEditorIntent, queueBeatmapEditorIntent, takeBeatmapEditorIntent } from '@/lib/beatmapLinkIntent';

beforeEach(() => { takeBeatmapEditorIntent(); });

describe('推荐卡片交给编辑器的临时调取请求', () => {
  it('只保留最新链接，读取时不会写入浏览器存储', () => {
    queueBeatmapEditorIntent('https://osu.ppy.sh/beatmapsets/1');
    const next = queueBeatmapEditorIntent('https://osu.ppy.sh/beatmapsets/2');
    expect(getBeatmapEditorIntent()).toEqual(next);
    expect(getBeatmapEditorIntent()).toEqual(next);
  });
  it('旧请求完成不能清掉新请求', () => {
    const old = queueBeatmapEditorIntent('https://osu.ppy.sh/beatmapsets/1');
    const current = queueBeatmapEditorIntent('https://osu.ppy.sh/beatmapsets/2');
    clearBeatmapEditorIntent(old.id);
    expect(getBeatmapEditorIntent()).toEqual(current);
    clearBeatmapEditorIntent(current.id);
    expect(getBeatmapEditorIntent()).toBeNull();
  });
  it('领取一次后清空，不会进入另一个编辑器会话', () => {
    const intent = queueBeatmapEditorIntent('https://osu.ppy.sh/beatmapsets/3');
    expect(takeBeatmapEditorIntent()).toEqual(intent);
    expect(takeBeatmapEditorIntent()).toBeNull();
  });
});
