// Phase 8：.osu 写器单测（模型 → 文本；raw 未修改原样回填）。
import { describe, expect, it } from 'vitest';
import { parseOsu } from '@/editor/import/osuParser';
import { osuExportFilename, serializeOsu, trimFloat } from '@/editor/export/osuWriter';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import { createEmptyBeatmapData, type EditorBeatmapData } from '@/editor/beatmap/types';

function base(): EditorBeatmapData {
  return createEmptyBeatmapData();
}

describe('trimFloat（ppy 不变区域浮点惯例）', () => {
  it('整数无小数点；小数最短往返', () => {
    expect(trimFloat(500)).toBe('500');
    expect(trimFloat(-100)).toBe('-100');
    expect(trimFloat(333.333333333333)).toBe('333.333333333333');
    expect(trimFloat(-66.6666666666667)).toBe('-66.6666666666667');
    expect(trimFloat(3.59999990463257)).toBe('3.59999990463257');
    expect(trimFloat(159.375)).toBe('159.375');
  });
});

describe('头部与区段骨架', () => {
  it('统一写 osu file format v14，含全部已知区段头', () => {
    const out = serializeOsu(base());
    expect(out.startsWith('osu file format v14')).toBe(true);
    for (const s of ['[General]', '[Editor]', '[Metadata]', '[Difficulty]', '[Events]', '[TimingPoints]', '[Colours]', '[HitObjects]'])
      expect(out).toContain(s);
  });

  it('沿用 raw 的 BOM/EOL 设置', () => {
    const data = base();
    data.raw = { bom: true, eol: '\r\n', preamble: [], rawSections: [], extraLines: {} };
    const out = serializeOsu(data);
    expect(out.charCodeAt(0)).toBe(0xfeff);
    expect(out).toContain('\r\n[General]\r\n');
    const data2 = base();
    data2.raw = { bom: false, eol: '\n', preamble: [], rawSections: [], extraLines: {} };
    expect(serializeOsu(data2).charCodeAt(0)).not.toBe(0xfeff);
    expect(serializeOsu(data2)).not.toContain('\r\n');
  });

  it('无 raw（编辑器新建）默认 LF 无 BOM', () => {
    const out = serializeOsu(base());
    expect(out.charCodeAt(0)).not.toBe(0xfeff);
  });
});

describe('已建模区段从模型生成', () => {
  it('General/Editor/Metadata/Difficulty 规范输出', () => {
    const d = base();
    d.general.audioFilename = 'a.mp3';
    d.general.sampleSet = 'soft';
    d.editor.bookmarks = [100, 200];
    d.metadata.title = 'T';
    d.metadata.beatmapId = 7;
    d.difficulty.cs = 4.5;
    const out = serializeOsu(d);
    expect(out).toContain('AudioFilename: a.mp3');
    expect(out).toContain('SampleSet: Soft');
    expect(out).toContain('Mode: 0');
    expect(out).toContain('Bookmarks: 100,200');
    expect(out).toContain('Title: T');
    expect(out).toContain('BeatmapID: 7');
    expect(out).toContain('CircleSize: 4.5');
  });

  it('Events：背景/视频/break 从模型生成', () => {
    const d = base();
    d.events.background = 'bg.jpg';
    d.events.videos = [{ filename: 'v.mp4', offset: 500 }];
    d.events.breaks = [{ start: 100, end: 200 }];
    const out = serializeOsu(d);
    expect(out).toContain('0,0,"bg.jpg",0,0');
    expect(out).toContain('1,500,"v.mp4"');
    expect(out).toContain('2,100,200');
  });

  it('Colours：ComboN 编号重建 + custom 键', () => {
    const d = base();
    d.colours.combo = [
      [255, 128, 128],
      [128, 255, 128],
    ];
    d.colours.custom = { SliderBorder: '255,255,255' };
    const out = serializeOsu(d);
    expect(out).toContain('Combo1 : 255,128,128');
    expect(out).toContain('Combo2 : 128,255,128');
    expect(out).toContain('SliderBorder : 255,255,255');
  });
});

describe('extraLines / rawSections / preamble 回填', () => {
  it('extraLines 按 after 锚点穿插（未修改内容字节级一致）', () => {
    const text = 'osu file format v14\n\n[General]\n// 注释\nAudioFilename: a.mp3\n\nSkinPreference: Default\nMode: 0\n';
    const r = parseOsu(text);
    const out = serializeOsu(r.data);
    const lines = out.split('\n');
    const gi = lines.indexOf('[General]');
    expect(lines.slice(gi + 1, gi + 7)).toEqual([
      '// 注释',
      'AudioFilename: a.mp3',
      '',
      'SkinPreference: Default',
      'AudioLeadIn: 0',
      'PreviewTime: -1',
    ]);
  });

  it('rawSections 按 before 锚点插回未知 section', () => {
    const text = 'osu file format v14\n\n[General]\nMode: 0\n\n[Foo]\na: b\n\n[Metadata]\nTitle: x\n';
    const r = parseOsu(text);
    const out = serializeOsu(r.data);
    expect(out.indexOf('[Foo]')).toBeLessThan(out.indexOf('[Metadata]'));
    expect(out).toContain('[Foo]\na: b\n');
  });

  it('preamble 写在版本头之后、首区段之前', () => {
    const r = parseOsu('osu file format v14\n\n// 顶部\n[General]\nMode: 0\n');
    const out = serializeOsu(r.data);
    const lines = out.split('\n');
    expect(lines[0]).toBe('osu file format v14');
    expect(lines[1]).toBe('');
    expect(lines[2]).toBe('// 顶部');
  });
});

describe('TimingPoints 写出', () => {
  it('红绿行按时间稳定排序，8 列规范格式', () => {
    const d = base();
    d.timingPoints.push(
      { time: 1000, beatLength: -66.6666666666667, meter: 4, sampleSet: 'drum', sampleIndex: 5, volume: 60, uninherited: false, effects: 1 },
      { time: 500, beatLength: 400, meter: 3, sampleSet: 'soft', sampleIndex: 1, volume: 80, uninherited: true, effects: 9 },
    );
    const out = serializeOsu(d);
    const ti = out.indexOf('[TimingPoints]');
    const section = out.slice(ti, out.indexOf('[Colours]'));
    expect(section).toContain('500,400,3,2,1,80,1,9\n');
    expect(section).toContain('1000,-66.6666666666667,4,3,5,60,0,1\n');
  });

  it('未修改行原样回填（保留列缺失形态）；修改后重写为 8 列', () => {
    const r = parseOsu('osu file format v14\n\n[TimingPoints]\n3500,600,4,2\n');
    const unmodified = serializeOsu(r.data);
    expect(unmodified).toContain('3500,600,4,2\n');
    r.data.timingPoints[0].volume = 55;
    const modified = serializeOsu(r.data);
    expect(modified).toContain('3500,600,4,2,0,55,1,0\n');
    expect(modified).not.toContain('3500,600,4,2\n');
  });

  it('v<5 导入的行：时间已 +24，raw 不命中（重写为偏移后时间）', () => {
    const r = parseOsu('osu file format v3\n\n[TimingPoints]\n48,500,4,1,1,100,1,0\n');
    expect(r.data.timingPoints[0].time).toBe(72);
    const out = serializeOsu(r.data);
    expect(out).toContain('72,500,4,1,1,100,1,0\n');
    expect(out).not.toContain('48,500');
  });
});

describe('HitObjects 写出', () => {
  it('圈/转盘行格式与 type 位组合', () => {
    const d = base();
    d.hitObjects.push(
      createCircle({ x: 100, y: 200, time: 1000, newCombo: true, comboOffset: 3, hitSound: { whistle: true, finish: false, clap: true } }),
      createSpinner({ time: 2000, endTime: 3000 }),
    );
    const out = serializeOsu(d);
    expect(out).toContain('100,200,1000,53,10,0:0:0:0:\n');
    expect(out).toContain('256,192,2000,8,0,3000,0:0:0:0:\n');
  });

  it('物件时间为小数时导出取整（stable 整数毫秒语义；反选等变换可能产生浮点时间）', () => {
    const d = base();
    d.hitObjects.push(
      createCircle({ x: 100, y: 200, time: 1234.56 }),
      createSpinner({ time: 2000.4, endTime: 3000.6 }),
    );
    const out = serializeOsu(d);
    expect(out).toContain('100,200,1235,1,0,0:0:0:0:\n');
    expect(out).toContain('256,192,2000,8,0,3001,0:0:0:0:\n');
  });

  it('滑条：曲线串/红锚点/显式段字母/edgeSounds/edgeSets/length', () => {
    const d = base();
    d.timingPoints.push({ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 });
    d.hitObjects.push(
      createSlider({
        x: 100,
        y: 100,
        time: 1000,
        curvePoints: [
          { x: 100, y: 100, type: 'B' },
          { x: 200, y: 100 },
          { x: 200, y: 100 },
          { x: 300, y: 200, type: 'P' },
          { x: 350, y: 200 },
          { x: 400, y: 100 },
        ],
        spanCount: 2,
        pixelLength: 500,
        edgeSounds: [
          { whistle: true, finish: false, clap: false },
          { whistle: false, finish: false, clap: false },
          { whistle: false, finish: false, clap: true },
        ],
      }),
    );
    const out = serializeOsu(d);
    expect(out).toContain('100,100,1000,2,0,B|200:100|200:100|P|300:200|350:200|400:100,2,500,2|0|8,0:0|0:0|0:0,0:0:0:0:\n');
  });

  it('length=null 时写计算路径长度（ppy ExpectedDistance ?? Distance）', () => {
    const d = base();
    d.timingPoints.push({ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 });
    d.hitObjects.push(
      createSlider({ x: 0, y: 0, time: 0, curvePoints: [{ x: 0, y: 0, type: 'L' }, { x: 100, y: 0 }], spanCount: 1, pixelLength: null }),
    );
    const out = serializeOsu(d);
    expect(out).toContain(',1,100,0|0,0:0|0:0,0:0:0:0:\n');
  });

  it('折返数变化后 raw 尾串被丢弃：导出按模型节点数写，不泄漏旧折返的尾项', () => {
    const d = base();
    d.timingPoints.push({ time: 0, beatLength: 500, meter: 4, sampleSet: 'normal', sampleIndex: 0, volume: 100, uninherited: true, effects: 0 });
    const slider = createSlider({
      x: 100, y: 100, time: 1000,
      curvePoints: [{ x: 100, y: 100, type: 'L' }, { x: 240, y: 100 }],
      spanCount: 2, pixelLength: 140,
    });
    slider.edgeSounds = [
      { whistle: false, finish: false, clap: false },
      { whistle: false, finish: false, clap: true },
      { whistle: true, finish: false, clap: false },
    ];
    slider.raw = { edgeSounds: '0|4|2', edgeSets: '0:0|0:0|0:0' };
    d.hitObjects.push(slider);
    new EditorBeatmap(d).setSliderSpanState(
      slider.id, 1, 105,
      [slider.edgeSounds[0], slider.edgeSounds[1]],
      [slider.edgeSets[0], slider.edgeSets[1]],
    );
    const out = serializeOsu(d);
    expect(out).toContain('100,100,1000,2,0,L|240:100,1,105,0|8,0:0|0:0,0:0:0:0:\n');
    expect(out).not.toContain('0|4|2');
  });

  it('hitSample 尾串：inherit→0、显式值、rawFilename、sampleRef→sampleMap 净化名', () => {
    const d = base();
    d.hitObjects.push(
      createCircle({ x: 1, y: 2, time: 1 }),
      createCircle({
        x: 3,
        y: 4,
        time: 2,
        hitSample: { normalSet: 'soft', additionSet: 'drum', customIndex: 4, volume: 70 },
      }),
      createCircle({
        x: 5,
        y: 6,
        time: 3,
        hitSample: {
          normalSet: 'normal',
          additionSet: 'normal',
          customIndex: 0,
          volume: 0,
          normalSetInherit: true,
          additionSetInherit: true,
          rawFilename: 'kick.wav',
        },
      }),
      createCircle({
        x: 7,
        y: 8,
        time: 4,
        hitSample: {
          normalSet: 'normal',
          additionSet: 'normal',
          customIndex: 0,
          volume: 80,
          sampleRef: { kind: 'library', entryKey: '/sounds|dir/My Kick.wav' },
        },
      }),
    );
    const out = serializeOsu(d, { sampleMap: { '/sounds|dir/My Kick.wav': 'My Kick.wav' } });
    expect(out).toContain('1,2,1,1,0,0:0:0:0:\n');
    expect(out).toContain('3,4,2,1,0,2:3:4:70:\n');
    expect(out).toContain('5,6,3,1,0,0:0:0:0:kick.wav\n');
    expect(out).toContain('7,8,4,1,0,1:1:0:80:My Kick.wav\n');
  });

  it('尾串未修改 → raw 原样回填（含非常规形态）；修改 → 重写', () => {
    const r = parseOsu('osu file format v14\n\n[HitObjects]\n100,100,1000,1,0,1:1\n');
    expect(serializeOsu(r.data)).toContain('100,100,1000,5,0,1:1\n');
    r.data.hitObjects[0].hitSample.volume = 66;
    expect(serializeOsu(r.data)).toContain('100,100,1000,5,0,1:1:0:66:\n');
  });

  it('物件按 time 稳定排序写出', () => {
    const d = base();
    const a = createCircle({ x: 1, y: 1, time: 3000 });
    const b = createCircle({ x: 2, y: 2, time: 1000 });
    d.hitObjects.push(a, b);
    d.hitObjects.sort((x, y) => x.time - y.time);
    const out = serializeOsu(d);
    expect(out.indexOf('2,2,1000')).toBeLessThan(out.indexOf('1,1,3000'));
  });

  it('v128 导入的坐标写出 v14 时 (int) 截断', () => {
    const r = parseOsu('osu file format v128\n\n[HitObjects]\n256.99853,256.001,1000,1,0\n');
    const out = serializeOsu(r.data);
    expect(out).toContain('256,256,1000,5,0,0:0:0:0:\n');
  });
});

describe('导出文件名净化', () => {
  it('{artist} - {title} ({creator}) [{version}].osu 并剥非法字符', () => {
    const d = base();
    d.metadata.artist = 'A:B';
    d.metadata.title = 'T*?';
    d.metadata.creator = 'C/D';
    d.metadata.version = 'V|E';
    expect(osuExportFilename(d.metadata)).toBe('AB - T (CD) [VE].osu');
  });

  it('全空回退 beatmap.osu', () => {
    expect(osuExportFilename(createEmptyBeatmapData().metadata)).toBe('beatmap.osu');
  });
});
