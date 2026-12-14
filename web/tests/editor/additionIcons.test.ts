// Addition 大图标按钮的自绘 SVG（布局整改：Whistle=口哨声波 / Finish=镲片 / Clap=拍手）。
// 结构断言（不渲染）：三个图标都是内联 <svg>、统一 viewBox、渐变 id 互不相同
// （同页三个 SVG 各自的 <defs> 不能撞 id）、激活/未激活都可用。

import { describe, expect, it } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import { ADDITION_ICONS, ClapIcon, FinishIcon, WhistleIcon } from '@/editor/additionIcons';

function flatten(node: ReactNode): ReactElement[] {
  const out: ReactElement[] = [];
  const walk = (n: ReactNode) => {
    if (n === null || n === undefined || typeof n === 'boolean') return;
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if (typeof n === 'object' && 'type' in (n as object)) {
      const el = n as ReactElement;
      out.push(el);
      walk(el.props?.children as ReactNode);
    }
  };
  walk(node);
  return out;
}

function gradientIds(el: ReactElement): string[] {
  return flatten(el)
    .filter((e) => e.type === 'linearGradient' || e.type === 'radialGradient')
    .map((e) => String(e.props.id));
}

describe('Addition 自绘图标（结构契约）', () => {
  it('三个图标齐备：whistle / finish / clap', () => {
    expect(Object.keys(ADDITION_ICONS).sort()).toEqual(['clap', 'finish', 'whistle']);
  });

  it.each([
    ['whistle', WhistleIcon],
    ['finish', FinishIcon],
    ['clap', ClapIcon],
  ] as const)('%s：内联 svg + 统一 viewBox + 含渐变', (_name, Icon) => {
    const el = Icon({ active: true });
    expect(el.type).toBe('svg');
    expect(el.props.viewBox).toBe('0 0 120 72');
    expect(gradientIds(el).length).toBeGreaterThan(0);
    // 未激活态同样可构造（currentColor 路径）
    expect(Icon({ active: false }).type).toBe('svg');
  });

  it('三个图标的渐变 id 互不相同（同页共存不撞 defs）', () => {
    const all = [WhistleIcon, FinishIcon, ClapIcon].flatMap((Icon) => gradientIds(Icon({ active: true })));
    expect(new Set(all).size).toBe(all.length);
  });
});
