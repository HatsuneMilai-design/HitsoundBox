import { HsbCheckbox } from '@/components/ui';
// HitsoundPanel 结构测试（不渲染，直接调用函数组件走 ReactElement 树，
// 同 additionIcons.test.ts 模式）。
// Playfield 直点部位编辑重构（2026-10-05）：节点行堆（每节点两行按钮）已删除——
// 单选滑条时面板只显示一个「当前部位」编辑卡（标题 = 头/折返 i/尾/身子）：
// - 头/折返/尾卡：W/E/R（大图标按钮）+ bank N/S/D + 附加组 n/s/d + ▶试听 + ⇉应用到所有节点；
// - 身子卡：sliderslide 信息（当前 bank + 音量）+ 本体 Whistle 开关（= sliderwhistle，
//   2026-10-07）+ 开启时 sliderwhistle 信息 + ▶ 循环试听 + 不可绑定提示（ppy 规则不变）；
// - 单选转盘：spinnerspin 信息（bank/音量/SpinsRequired）+ ▶ 试听（2026-10-07）；
// - 无聚焦部位（框选整个滑条）→ 维持对象级编辑区 + 「点击 Playfield 部位」提示；
// - 聚焦时对象级编辑区（SampleSet/Additions/Addition 按钮）整体让位给部位卡。
// 2026-10-07：对象级编辑区删音量/自定义槽/复制粘贴替换 HS/Addition 标签；两下拉加 Auto。

import { describe, expect, it, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import { createSlider, createCircle, createSpinner } from '@/editor/objects/hitObject';
import { HitsoundPanel, type HitsoundPanelProps } from '@/editor/HitsoundPanel';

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
      walk((el.props as { children?: ReactNode }).children);
    }
  };
  walk(node);
  return out;
}

function allText(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(allText).join('');
  if (typeof node === 'object' && 'props' in (node as object)) {
    return allText((node as ReactElement).props.children as ReactNode);
  }
  return '';
}

function findByTestId(root: ReactElement, testid: string): ReactElement | undefined {
  return flatten(root).find((e) => (e.props as Record<string, unknown>)['data-testid'] === testid);
}

function allTestIds(root: ReactElement): string[] {
  return flatten(root)
    .map((e) => (e.props as Record<string, unknown>)['data-testid'] as string | undefined)
    .filter((t): t is string => typeof t === 'string');
}

function makeProps(overrides: Partial<HitsoundPanelProps> = {}): HitsoundPanelProps {
  const noop = () => {};
  return {
    targets: [],
    defaults: null,
    missingCount: 0,
    onToggleAddition: noop,
    onSetBank: noop,
    ...overrides,
  };
}

function makeSlider(spanCount = 2) {
  return createSlider({
    id: 's1',
    x: 100,
    y: 100,
    time: 2000,
    spanCount,
    curvePoints: [
      { x: 100, y: 100, type: 'L' },
      { x: 300, y: 100 },
    ],
    pixelLength: 200,
  });
}

/** 无聚焦部位时的对象级编辑区 testid（聚焦后应整体让位）。 */
const OBJECT_SECTION_IDS = ['hs-bank-select', 'hs-addbank-select', 'hs-flag-whistle'];

describe('HitsoundPanel：无聚焦部位（框选/对象级编辑）', () => {
  it('单选滑条无聚焦 → 统一面板（SampleSet / Additions / W·F·C）；无部位卡、无说明文字', () => {
    const el = HitsoundPanel(makeProps({ targets: [makeSlider(2)] }));
    for (const id of OBJECT_SECTION_IDS) expect(findByTestId(el, id), id).toBeDefined();
    expect(allText(findByTestId(el, 'hitsound-target'))).toBe('选中 1 个');
    const ids = allTestIds(el);
    expect(ids.some((t) => t.startsWith('hs-part-'))).toBe(false);
    expect(ids.some((t) => t.startsWith('hs-node-'))).toBe(false);
    expect(ids).not.toContain('hs-tick-hint');
  });

  it('多选（含滑条）/ 单选 circle → 统一面板', () => {
    const circle = createCircle({ id: 'c1', x: 100, y: 100, time: 1000 });
    for (const targets of [[makeSlider(2), circle], [circle]]) {
      const el = HitsoundPanel(makeProps({ targets }));
      for (const id of OBJECT_SECTION_IDS) expect(findByTestId(el, id), id).toBeDefined();
    }
  });
});

describe('HitsoundPanel：SampleSet/Additions 下拉 Auto（inherit = 跟随红/绿线音效组）', () => {
  /** 两下拉都含 Auto 选项；返回值（select.props.value）。 */
  function selectInfo(el: ReactElement, testid: string) {
    const sel = findByTestId(el, testid)!;
    const options = flatten((sel.props as { children?: ReactNode }).children)
      .filter((o) => o.type === 'option')
      .map((o) => (o.props as { value: string }).value);
    return { value: (sel.props as { value: string }).value, options };
  }

  it('全继承 hitSample（新建物件默认）→ 两下拉都显示 Auto；选项含 auto + 三 bank', () => {
    const circle = createCircle({ id: 'c1', x: 100, y: 100, time: 1000 }); // defaultHitSample 全继承
    const el = HitsoundPanel(makeProps({ targets: [circle] }));
    const both = selectInfo(el, 'hs-bank-select');
    const add = selectInfo(el, 'hs-addbank-select');
    expect(both.value).toBe('auto');
    expect(add.value).toBe('auto');
    for (const v of ['auto', 'normal', 'soft', 'drum']) {
      expect(both.options).toContain(v);
      expect(add.options).toContain(v);
    }
  });

  it('无选中 + 放置默认值未设置 → 两下拉默认 Auto（与 defaultHitSample 全继承同源，2026-10-08）', () => {
    const el = HitsoundPanel(makeProps({ targets: [], defaults: null }));
    expect(allText(findByTestId(el, 'hitsound-target'))).toBe('放置默认值（未设置）');
    expect(selectInfo(el, 'hs-bank-select').value).toBe('auto');
    expect(selectInfo(el, 'hs-addbank-select').value).toBe('auto');
  });

  it('无选中 + 已设放置默认值 → 显示设置值（不被 Auto 兜底覆盖）', () => {
    const el = HitsoundPanel(
      makeProps({
        targets: [],
        defaults: {
          hitSound: { whistle: false, finish: false, clap: false },
          hitSample: { normalSet: 'drum', additionSet: 'drum', customIndex: 0, volume: 0 },
        },
      }),
    );
    expect(selectInfo(el, 'hs-bank-select').value).toBe('drum');
    expect(selectInfo(el, 'hs-addbank-select').value).toBe('drum');
  });

  it('显式 bank（无继承）→ 下拉显示该 bank，不显示混合', () => {
    const circle = createCircle({
      id: 'c1',
      x: 100,
      y: 100,
      time: 1000,
      hitSample: { normalSet: 'soft', additionSet: 'soft', customIndex: 0, volume: 0 },
    });
    const el = HitsoundPanel(makeProps({ targets: [circle] }));
    expect(selectInfo(el, 'hs-bank-select').value).toBe('soft');
    expect(selectInfo(el, 'hs-addbank-select').value).toBe('soft');
  });

  it('normal 侧继承 + addition 显式 → SampleSet=Auto、Additions=drum（两侧各自显示，2026-10-08 ppy）', () => {
    const circle = createCircle({
      id: 'c1',
      x: 100,
      y: 100,
      time: 1000,
      hitSample: { normalSet: 'normal', additionSet: 'drum', customIndex: 0, volume: 0, normalSetInherit: true },
    });
    const el = HitsoundPanel(makeProps({ targets: [circle] }));
    expect(selectInfo(el, 'hs-bank-select').value).toBe('auto');
    expect(selectInfo(el, 'hs-addbank-select').value).toBe('drum');
  });

  it('截图情形：normal 显式 Soft + 附加组 Auto（.osu 2:0）→ SampleSet=soft、Additions=auto，无「混合」', () => {
    const circle = createCircle({
      id: 'c1',
      x: 100,
      y: 100,
      time: 1000,
      hitSample: { normalSet: 'soft', additionSet: 'soft', customIndex: 0, volume: 0, additionSetInherit: true },
    });
    const el = HitsoundPanel(makeProps({ targets: [circle] }));
    expect(selectInfo(el, 'hs-bank-select').value).toBe('soft');
    expect(selectInfo(el, 'hs-addbank-select').value).toBe('auto');
    expect(selectInfo(el, 'hs-bank-select').options).not.toContain('');
    expect(allText(el)).not.toContain('混合');
  });

  it('多选 bank 不一致 → 下拉显示「选中物件不一致」占位', () => {
    const a = createCircle({ id: 'a', x: 0, y: 0, time: 1000, hitSample: { normalSet: 'soft', additionSet: 'soft', customIndex: 0, volume: 0 } });
    const b = createCircle({ id: 'b', x: 0, y: 0, time: 2000, hitSample: { normalSet: 'drum', additionSet: 'soft', customIndex: 0, volume: 0 } });
    const el = HitsoundPanel(makeProps({ targets: [a, b] }));
    const both = selectInfo(el, 'hs-bank-select');
    expect(both.value).toBe('');
    expect(both.options).toContain('');
    expect(allText(findByTestId(el, 'hs-bank-select'))).toContain('选中物件不一致');
    expect(selectInfo(el, 'hs-addbank-select').value).toBe('soft');
  });

  it('Whistle/Finish/Clap 三态：滑条本体有、节点没有 → 「部分」（data-state=some），不算已开', () => {
    const s = makeSlider(2);
    s.hitSound = { whistle: true, finish: false, clap: false };
    const el = HitsoundPanel(makeProps({ targets: [s] }));
    const btn = findByTestId(el, 'hs-flag-whistle')!;
    expect((btn.props as Record<string, unknown>)['data-state']).toBe('some');
    expect(allText(btn)).toContain('部分');
    expect((findByTestId(el, 'hs-flag-finish')!.props as Record<string, unknown>)['data-state']).toBe('none');
  });

  it('选 Auto → onSetBank 带 auto（SampleSet = normal 侧 / Additions 两路）', () => {
    const onSetBank = vi.fn();
    const circle = createCircle({ id: 'c1', x: 100, y: 100, time: 1000 });
    const el = HitsoundPanel(makeProps({ targets: [circle], onSetBank }));
    (findByTestId(el, 'hs-bank-select')!.props as { onChange: (e: { target: { value: string } }) => void }).onChange({
      target: { value: 'auto' },
    });
    expect(onSetBank).toHaveBeenCalledWith('normal', 'auto');
    (findByTestId(el, 'hs-addbank-select')!.props as { onChange: (e: { target: { value: string } }) => void }).onChange({
      target: { value: 'auto' },
    });
    expect(onSetBank).toHaveBeenCalledWith('addition', 'auto');
  });
});

// 2026-10-08 用户定：二次点击滑条部位不再弹单独的部位卡，面板保持统一样式（与无选中 / 整选相同），
// 控件作用于并显示聚焦部位（节点 = edgeSounds/edgeSets；身子 = 滑条本体 hitSound/hitSample）；
// 编辑回调仍是 onSetBank / onToggleAddition，按聚焦路由在 EditorView。
describe('HitsoundPanel：聚焦滑条部位 → 统一面板（2026-10-08）', () => {
  function sel(el: ReturnType<typeof HitsoundPanel>, id: string) {
    return (findByTestId(el, id)!.props as { value: string }).value;
  }
  const flagState = (el: ReturnType<typeof HitsoundPanel>, flag: string) =>
    (findByTestId(el, `hs-flag-${flag}`)!.props as Record<string, unknown>)['data-state'];

  it('聚焦头 → 统一面板、无部位卡；标题标出部位', () => {
    const el = HitsoundPanel(makeProps({ targets: [makeSlider(2)], focusedPart: { kind: 'nodes', nodeIndices: [0] } }));
    for (const id of OBJECT_SECTION_IDS) expect(findByTestId(el, id), id).toBeDefined();
    expect(allTestIds(el).some((t) => t.startsWith('hs-part-'))).toBe(false);
    expect(allText(findByTestId(el, 'hitsound-target'))).toBe('选中 1 个 · 头');
  });

  it('显示聚焦节点自己的值（不是整条滑条的汇总）', () => {
    const s = makeSlider(3);
    s.edgeSounds[1] = { whistle: true, finish: false, clap: false };
    s.edgeSets[1] = { normalSet: 'drum', additionSet: 'soft' };
    const whole = HitsoundPanel(makeProps({ targets: [s] }));
    expect(flagState(whole, 'whistle')).toBe('some');
    const el = HitsoundPanel(makeProps({ targets: [s], focusedPart: { kind: 'nodes', nodeIndices: [1] } }));
    expect(allText(findByTestId(el, 'hitsound-target'))).toBe('选中 1 个 · 折返1');
    expect(flagState(el, 'whistle')).toBe('all');
    expect(sel(el, 'hs-bank-select')).toBe('drum');
    expect(sel(el, 'hs-addbank-select')).toBe('soft');
  });

  it('重合位置多节点：标题列出全部，三态按这些节点汇总', () => {
    const s = makeSlider(3);
    s.edgeSounds[0] = { whistle: true, finish: false, clap: false };
    s.edgeSounds[3] = { whistle: true, finish: true, clap: false };
    const el = HitsoundPanel(makeProps({ targets: [s], focusedPart: { kind: 'nodes', nodeIndices: [0, 3] } }));
    expect(allText(findByTestId(el, 'hitsound-target'))).toBe('选中 1 个 · 头 / 尾');
    expect(flagState(el, 'whistle')).toBe('all');
    expect(flagState(el, 'finish')).toBe('some');
  });

  it('聚焦身子：值取滑条本体；Finish / Clap 禁用（身子只有 sliderslide / sliderwhistle）', () => {
    const s = makeSlider(2);
    s.hitSound = { whistle: true, finish: false, clap: false };
    s.hitSample = { normalSet: 'soft', additionSet: 'drum', customIndex: 0, volume: 0 };
    const el = HitsoundPanel(makeProps({ targets: [s], focusedPart: { kind: 'body' } }));
    expect(allText(findByTestId(el, 'hitsound-target'))).toBe('选中 1 个 · 身子');
    expect(flagState(el, 'whistle')).toBe('all');
    expect(sel(el, 'hs-bank-select')).toBe('soft');
    expect(sel(el, 'hs-addbank-select')).toBe('drum');
    const disabled = (flag: string) => (findByTestId(el, `hs-flag-${flag}`)!.props as { disabled?: boolean }).disabled;
    expect(disabled('whistle')).toBeFalsy();
    expect(disabled('finish')).toBe(true);
    expect(disabled('clap')).toBe(true);
  });

  it('编辑回调不变：onSetBank / onToggleAddition（EditorView 按聚焦路由到节点 / 本体）', () => {
    const onSetBank = vi.fn();
    const onToggleAddition = vi.fn();
    const el = HitsoundPanel(
      makeProps({ targets: [makeSlider(2)], focusedPart: { kind: 'nodes', nodeIndices: [1] }, onSetBank, onToggleAddition }),
    );
    (findByTestId(el, 'hs-bank-select')!.props as { onChange: (e: { target: { value: string } }) => void }).onChange({
      target: { value: 'drum' },
    });
    expect(onSetBank).toHaveBeenCalledWith('normal', 'drum');
    (findByTestId(el, 'hs-flag-clap')!.props as { onClick: () => void }).onClick();
    expect(onToggleAddition).toHaveBeenCalledWith('clap');
  });

  it('聚焦下标全越界（陈旧值）→ 按无聚焦显示', () => {
    const el = HitsoundPanel(makeProps({ targets: [makeSlider(1)], focusedPart: { kind: 'nodes', nodeIndices: [5] } }));
    expect(allText(findByTestId(el, 'hitsound-target'))).toBe('选中 1 个');
  });
});

describe('HitsoundPanel：转盘 spinnerspin 行（2026-10-07）', () => {
  const spinner = () => createSpinner({ id: 'sp', time: 5000, endTime: 7000 });

  it('单选转盘 → spinnerspin 信息（bank 全名/音量/需转圈数）+ ▶ = onAuditionSpinnerSpin；对象级编辑区照常', () => {
    const onAuditionSpinnerSpin = vi.fn();
    const el = HitsoundPanel(
      makeProps({ targets: [spinner()], spinnerSpin: { bank: 'soft', volume: 70, spinsRequired: 5 }, onAuditionSpinnerSpin }),
    );
    const row = findByTestId(el, 'hs-spinner-spin');
    expect(row).toBeDefined();
    const text = allText(row);
    expect(text).toContain('spinnerspin');
    expect(text).toContain('Soft');
    expect(text).toContain('70');
    expect(text).toContain('5');
    const btn = findByTestId(el, 'hs-spinner-spin-audition');
    (btn!.props as { onClick?: () => void }).onClick?.();
    expect(onAuditionSpinnerSpin).toHaveBeenCalledTimes(1);
    expect(findByTestId(el, 'hs-bank-select')).toBeDefined();
  });

  it('SpinsRequired = 0（spinnerSpin = null）→ 提示 autoplay 不转、不发声；无 ▶', () => {
    const el = HitsoundPanel(makeProps({ targets: [spinner()], spinnerSpin: null }));
    expect(allText(findByTestId(el, 'hs-spinner-spin'))).toContain('不发');
    expect(findByTestId(el, 'hs-spinner-spin-audition')).toBeUndefined();
  });

  it('非转盘 / 多选 → 无 spinnerspin 行', () => {
    expect(findByTestId(HitsoundPanel(makeProps({ targets: [makeSlider(1)] })), 'hs-spinner-spin')).toBeUndefined();
    expect(findByTestId(HitsoundPanel(makeProps({ targets: [spinner(), spinner()] })), 'hs-spinner-spin')).toBeUndefined();
  });
});

describe('HitsoundPanel：SampleSet / Additions 简洁标签（2026-10-10）', () => {
  it('两项只显示名称和下拉选项，不显示说明或快捷键', () => {
    const el = HitsoundPanel(makeProps({}));
    expect(allText(findByTestId(el, 'hs-bank-row'))).toBe('SampleSetAutoNormalSoftDrumAdditionsAutoNormalSoftDrum');
    expect(findByTestId(el, 'hs-bank-hotkey')).toBeUndefined();
    expect(findByTestId(el, 'hs-addbank-hotkey')).toBeUndefined();
  });

  it('自定义键位不在下拉标签中显示，按钮键位提示仍保留', () => {
    const el = HitsoundPanel(
      makeProps({
        hotkeys: { whistle: '1', finish: '2', clap: '3', sampleSet: 'Shift+1/2/3/4', additions: 'Alt+1/2/3/4' },
      }),
    );
    expect(allText(findByTestId(el, 'hs-bank-row'))).toBe('SampleSetAutoNormalSoftDrumAdditionsAutoNormalSoftDrum');
    expect(allText(findByTestId(el, 'hs-flag-whistle'))).toContain('快捷键 1');
    expect(allText(findByTestId(el, 'hs-flag-finish'))).toContain('快捷键 2');
    expect(allText(findByTestId(el, 'hs-flag-clap'))).toContain('快捷键 3');
  });
});

describe('HitsoundPanel：随卡片宽度自适应排版（2026-10-08 可拆卡片，容器查询）', () => {
  const cls = (el: ReactElement | undefined) => String((el?.props as { className?: string } | undefined)?.className ?? '');

  it('面板根是容器查询容器；卡片 ≥420px 时两个下拉并排', () => {
    const el = HitsoundPanel(makeProps({}));
    expect(cls(findByTestId(el, 'hitsound-panel'))).toContain('@container');
    const row = findByTestId(el, 'hs-bank-row');
    expect(cls(row)).toContain('@min-[420px]:grid-cols-2');
    const ids = allTestIds(row!);
    expect(ids).toContain('hs-bank-select');
    expect(ids).toContain('hs-addbank-select');
  });

  it('卡片 ≥540px 时 Whistle / Finish / Clap 三个大按钮横排', () => {
    const grid = findByTestId(HitsoundPanel(makeProps({})), 'hs-addition-grid');
    expect(cls(grid)).toContain('@min-[540px]:grid-cols-3');
    expect(allTestIds(grid!).filter((t) => t.startsWith('hs-flag-'))).toEqual(['hs-flag-whistle', 'hs-flag-finish', 'hs-flag-clap']);
  });
});

describe('HitsoundPanel：右键快速加音效提示（2026-10-08，「功能」菜单开关打开时）', () => {
  const summary = 'SampleSet Soft · Additions Auto · Clap';

  it('没选中物件：标题标出「右键预设」；面板里不写用法说明（用户定：用法写在帮助里）', () => {
    const el = HitsoundPanel(makeProps({ quickHitsound: { summary } }));
    expect(allText(findByTestId(el, 'hitsound-target'))).toBe('放置默认值 · 右键预设');
    expect(findByTestId(el, 'hs-quick-hint')).toBeUndefined();
    expect(findByTestId(el, 'hs-quick-preset')).toBeUndefined();
  });

  it('选中物件时：顶部显示当前右键预设（面板显示的是选中物件，预设看不到）', () => {
    const circle = createCircle({ id: 'c1', x: 100, y: 100, time: 1000 });
    const el = HitsoundPanel(makeProps({ targets: [circle], quickHitsound: { summary } }));
    expect(allText(findByTestId(el, 'hs-quick-preset'))).toContain(summary);
  });

  it('开关关闭（不传）→ 不显示右键预设，标题照旧', () => {
    const el = HitsoundPanel(makeProps({}));
    expect(allText(findByTestId(el, 'hitsound-target'))).toBe('放置默认值（未设置）');
    expect(allTestIds(el)).not.toContain('hs-quick-preset');
  });
});

describe('HitsoundPanel：使用皮肤音效本机偏好', () => {
  it('未接入皮肤状态时保持原面板，不新增无效开关', () => {
    const el = HitsoundPanel(makeProps());
    expect(findByTestId(el, 'hs-skin-sounds-toggle')).toBeUndefined();
  });

  it.each([true, false])('受控状态为%s；切换只调用本机偏好，不写物件音效', enabled => {
    const onChange = vi.fn(), onToggleAddition = vi.fn(), onSetBank = vi.fn();
    const slider = makeSlider(2), before = JSON.stringify(slider);
    const el = HitsoundPanel(makeProps({ targets: [slider], onToggleAddition, onSetBank,
      skinSounds: { enabled, available: true, busy: false, onChange } }));
    const input = findByTestId(el, 'hs-skin-sounds-toggle')!.props as {
      type: string; checked: boolean; disabled: boolean; onChange: (event: { target: { checked: boolean } }) => void;
    };
    expect(findByTestId(el, 'hs-skin-sounds-toggle')!.type).toBe(HsbCheckbox); expect(input.checked).toBe(enabled); expect(input.disabled).toBe(false);
    input.onChange({ target: { checked: !enabled } });
    expect(onChange).toHaveBeenCalledExactlyOnceWith(!enabled);
    expect(onToggleAddition).not.toHaveBeenCalled(); expect(onSetBank).not.toHaveBeenCalled();
    expect(JSON.stringify(slider)).toBe(before);
  });

  it('当前没有皮肤音效仍可设置偏好，提示回退且忙碌时禁用', () => {
    for (const busy of [true, false]) {
      const el = HitsoundPanel(makeProps({ skinSounds: { enabled: true, available: false, busy, onChange: vi.fn() } }));
      const input = findByTestId(el, 'hs-skin-sounds-toggle')!.props as { disabled: boolean };
      expect(input.disabled).toBe(busy);
      const label = flatten(el).find(node => node.type === 'label' && allText(node).includes('使用皮肤音效'))!;
      const title = (label.props as { title: string }).title;
      expect(title).toContain('当前皮肤没有可用的自定义音效');
      expect(title).toContain('谱面指定的音效优先'); expect(title).toContain('不改变皮肤外观或谱面');
    }
  });

  it('开关位于编辑目标下方、bank和addition编辑控件上方', () => {
    const el = HitsoundPanel(makeProps({ skinSounds: { enabled: true, available: true, busy: false, onChange: vi.fn() } }));
    const ids = allTestIds(el);
    expect(ids.indexOf('hs-skin-sounds-toggle')).toBeGreaterThan(ids.indexOf('hitsound-target'));
    expect(ids.indexOf('hs-skin-sounds-toggle')).toBeLessThan(ids.indexOf('hs-bank-row'));
  });
});
