import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { SetNewComboCommand } from '@/editor/history/commands';
import { EditorHistory } from '@/editor/history/history';
import { selectionNewComboState, toggleSelectionNewCombo } from '@/editor/input/newCombo';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';

function setup() {
  const data = createEmptyBeatmapData();
  const first = createCircle({ x: 20, y: 30, time: 0 });
  const circle = createCircle({
    x: 50, y: 50, time: 1000, newCombo: true, comboOffset: 3,
    hitSound: { whistle: true, finish: false, clap: true },
    hitSample: { normalSet: 'soft', additionSet: 'drum', customIndex: 4, volume: 63, filename: 'accent.wav' },
  });
  const slider = createSlider({ x: 100, y: 100, time: 2000, comboOffset: 2,
    curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 300, y: 100 }], pixelLength: 200,
    edgeSounds: [{ whistle: false, finish: true, clap: false }, { whistle: true, finish: false, clap: false }],
  });
  const spinner = createSpinner({ time: 3000, endTime: 4000, newCombo: true, comboOffset: 5 });
  data.hitObjects = [first, circle, slider, spinner];
  const beatmap = new EditorBeatmap(data);
  const history = new EditorHistory(beatmap);
  return { beatmap, history, first, circle, slider, spinner };
}

describe('New Combo 选择操作', () => {
  it('状态只统计圆圈和滑条，混合／全开／空选择有明确状态', () => {
    const { circle, slider, spinner } = setup();
    expect(selectionNewComboState([circle, slider, spinner])).toEqual({ enabled: false, mixed: true, count: 2 });
    expect(selectionNewComboState([circle, spinner])).toEqual({ enabled: true, mixed: false, count: 1 });
    expect(selectionNewComboState([spinner])).toEqual({ enabled: false, mixed: false, count: 0 });
    expect(selectionNewComboState([])).toEqual({ enabled: false, mixed: false, count: 0 });
  });

  it('混合状态全开，保留全部音效／颜色偏移，单步撤销重做', () => {
    const { beatmap, history, circle, slider, spinner } = setup();
    const before = structuredClone(beatmap.objects);
    toggleSelectionNewCombo(history, [circle, slider, spinner]);
    expect(circle.newCombo).toBe(true);
    expect(slider.newCombo).toBe(true);
    expect(beatmap.objects.map((object) => ({ ...object, newCombo: false })))
      .toEqual(before.map((object) => ({ ...object, newCombo: false })));
    expect(spinner).toEqual(before[3]);
    history.undo();
    expect(beatmap.objects).toEqual(before);
    expect(history.canUndo).toBe(false);
    history.redo();
    expect(slider.newCombo).toBe(true);
  });

  it('全开状态一起关闭，撤销恢复两个不同物件', () => {
    const { history, circle, slider } = setup();
    slider.newCombo = true;
    toggleSelectionNewCombo(history, [circle, slider]);
    expect([circle.newCombo, slider.newCombo]).toEqual([false, false]);
    history.undo();
    expect([circle.newCombo, slider.newCombo]).toEqual([true, true]);
    expect(history.canUndo).toBe(false);
  });

  it('空选择或仅转盘不置脏、不产生历史', () => {
    const { history, spinner } = setup();
    toggleSelectionNewCombo(history, []);
    toggleSelectionNewCombo(history, [spinner]);
    expect(history.dirty).toBe(false);
    expect(history.canUndo).toBe(false);
  });

  it('专注模式禁止 NC 执行及撤销重做，切回物件模式恢复', () => {
    const { history, slider } = setup();
    history.setObjectEditingEnabled(false);
    history.execute(new SetNewComboCommand(slider.id, false, true));
    toggleSelectionNewCombo(history, [slider]);
    expect(slider.newCombo).toBe(false);
    expect(history.dirty).toBe(false);
    expect(history.canUndo).toBe(false);
    history.setObjectEditingEnabled(true);
    toggleSelectionNewCombo(history, [slider]);
    history.setObjectEditingEnabled(false);
    history.undo();
    expect(slider.newCombo).toBe(true);
    expect(history.canUndo).toBe(false);
    history.setObjectEditingEnabled(true);
    history.undo();
    history.setObjectEditingEnabled(false);
    history.redo();
    expect(slider.newCombo).toBe(false);
    expect(history.canRedo).toBe(false);
    history.setObjectEditingEnabled(true);
    history.redo();
    expect(slider.newCombo).toBe(true);
  });

  it('首物件标记关闭后仍自然作为派生 combo 的起点', () => {
    const { beatmap, history, first } = setup();
    toggleSelectionNewCombo(history, [first]);
    toggleSelectionNewCombo(history, [first]);
    expect(first.newCombo).toBe(false);
    expect(beatmap.comboInfoOf(first)?.indexInCurrentCombo).toBe(0);
  });
});
