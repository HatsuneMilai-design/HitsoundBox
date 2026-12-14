import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('LibraryCard 卡片键盘事件', () => {
  it('只处理卡片自身焦点的 Enter/Space，内部收藏按钮的按键不再冒泡打开库', () => {
    const source = readFileSync('src/components/LibraryCard.tsx', 'utf8');
    const start = source.indexOf('onKeyDown={(e) => {');
    const handler = source.slice(start, source.indexOf('className=', start));
    expect(handler).toContain('if (e.target !== e.currentTarget) return;');
    expect(handler.indexOf('e.target !== e.currentTarget')).toBeLessThan(handler.indexOf("e.key === 'Enter'"));
    expect(handler).toContain('onOpen?.()');
  });
});
