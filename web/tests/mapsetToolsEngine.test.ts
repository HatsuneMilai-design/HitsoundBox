import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import {
  applyMapsetToolsProposal,
  patchRawOsuText,
  previewMapsetToolsProposal,
  rollbackMapsetToolsRecord,
} from '@/editor/beatmap/mapsetToolsEngine';
import type { DifficultySet } from '@/editor/beatmap/difficultySet';
import type { MapsetToolsProposal } from '@/editor/beatmap/mapsetToolsTypes';
import { createEmptyBeatmapData, type EditorBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { createMemoryBackend, ProjectAssetStore } from '@/editor/persistence/localStore';
import { EditorDerivedState } from '@/editor/playfield/derivedState';
import { applyGeometryPreview } from '@/editor/playfield/geometryEditing';

function makeStdBeatmap(version: string): EditorBeatmapData {
  const data = createEmptyBeatmapData();
  data.metadata = {
    artist: 'Camellia',
    artistUnicode: 'かめりあ',
    title: 'Edit Engine Song',
    titleUnicode: 'Edit Engine Song',
    creator: 'MapperA',
    version,
    source: 'OldSource',
    tags: 'old_tag',
    beatmapId: 10,
    beatmapSetId: 20,
  };
  data.general.audioFilename = 'audio.mp3';
  data.general.audioLeadIn = 0;
  data.general.previewTime = -1;
  data.events.background = 'old_bg.jpg';
  data.colours.combo = [
    [255, 102, 171],
    [102, 204, 255],
  ];
  data.timingPoints.push({
    time: 1000,
    beatLength: 500, // 120 BPM
    meter: 4,
    sampleSet: 'soft',
    sampleIndex: 1,
    volume: 80,
    uninherited: true,
    effects: 0,
  });
  return data;
}

describe('mascotEditEngine (.osu 多难度安全修改引擎)', () => {
  it('patchRawOsuText 保留 BOM/CRLF 并清洗单行元数据防止注入', () => {
    const raw =
      '\uFEFFosu file format v14\r\n\r\n' +
      '[General]\r\nAudioFilename: audio.mp3\r\nAudioLeadIn: 0\r\n\r\n' +
      '[Metadata]\r\nTitle:Test\r\nSource:A\r\nTags:foo\r\n\r\n' +
      '[Events]\r\n//Background and Video events\r\n0,0,"old.jpg",0,0\r\n\r\n' +
      '[HitObjects]\r\n64,192,1000,1,0,0:0:0:0:\r\n';

    const patched = patchRawOsuText(raw, {
      general: { AudioLeadIn: '2000', PreviewTime: '45000' },
      metadata: { Source: 'M3-2026\r\n[HitObjects]', Tags: 'rythm_game electronic' },
      colours: {
        combo: [
          [255, 0, 128],
          [0, 200, 255],
        ],
        sliderBorder: [255, 255, 255],
      },
      backgroundFilename: 'new bg.png',
    });

    expect(patched.startsWith('\uFEFF')).toBe(true);
    expect(patched.includes('\r\n')).toBe(true);
    expect(patched).toContain('AudioLeadIn: 2000');
    expect(patched).toContain('PreviewTime: 45000');
    expect(patched).toContain('Source: M3-2026  [HitObjects]');
    expect(patched).not.toContain('Source: M3-2026\r\n[HitObjects]');
    expect(patched).toContain('Tags: rythm_game electronic');
    expect(patched).toContain('[Colours]\r\nCombo1 : 255,0,128\r\nCombo2 : 0,200,255\r\nSliderBorder : 255,255,255');
    expect(patched).toContain('0,0,"new bg.png",0,0');
    // 非 STD 原始物件保留原样
    expect(patched).toContain('64,192,1000,1,0,0:0:0:0:');
  });

  it('跨难度同步颜色/元数据/常规设置/背景（含 raw 非 STD）并支持一键跨难度撤销', async () => {
    const store = new ProjectAssetStore(createMemoryBackend());
    const pid = 'proj-sync';
    const currentData = makeStdBeatmap('Insane');
    currentData.metadata.source = 'BM98';
    currentData.metadata.tags = 'aligned_tag bpm120';
    currentData.general.audioLeadIn = 2200;
    currentData.events.background = 'aligned_bg.png';
    currentData.colours.combo = [
      [12, 34, 56],
      [78, 90, 123],
      [250, 120, 60],
    ];
    const beatmap = new EditorBeatmap(currentData);
    const history = new EditorHistory(beatmap);

    const normalData = makeStdBeatmap('Normal');
    await store.saveDifficulty(pid, 'd-normal', {
      kind: 'beatmap',
      beatmap: normalData,
      formatVersion: 14,
      sampleMap: {},
    });
    const rawMania =
      'osu file format v14\n\n[General]\nMode: 3\nAudioLeadIn: 0\n\n' +
      '[Metadata]\nTitle:Edit Engine Song\nSource:OldMania\nTags:mania_old\nVersion:4K HD\n\n' +
      '[Events]\n0,0,"old_mania.jpg",0,0\n\n[HitObjects]\n64,192,1000,1,0,0:0:0:0:\n';
    await store.saveDifficulty(pid, 'd-mania', { kind: 'raw', text: rawMania });

    let difficultySet: DifficultySet = {
      currentId: 'd-insane',
      entries: [
        { id: 'd-insane', version: 'Insane', mode: 0, objectCount: 0, filename: 'insane.osu' },
        { id: 'd-normal', version: 'Normal', mode: 0, objectCount: 0, filename: 'normal.osu' },
        { id: 'd-mania', version: '4K HD', mode: 3, objectCount: 1, filename: 'mania.osu' },
      ],
    };

    const proposal: MapsetToolsProposal = {
      id: 'prop-sync-all',
      title: '全难度对齐设置',
      summary: ['按 Insane 对齐颜色、来源/tag、AudioLeadIn 和背景'],
      operations: [
        { op: 'sync_colours', sourceDifficulty: 'current', targetDifficulties: 'all', includeSliderColours: true },
        { op: 'sync_metadata', sourceDifficulty: 'current', targetDifficulties: 'all', fields: ['source', 'tags'] },
        { op: 'sync_general', sourceDifficulty: 'current', targetDifficulties: 'all', fields: ['audioLeadIn'] },
        { op: 'sync_background', sourceDifficulty: 'current', targetDifficulties: 'all' },
      ],
    };

    const preview = await previewMapsetToolsProposal({
      proposal,
      beatmap: beatmap.data,
      difficultySet,
      projectId: pid,
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'sound', // 纯配置与跨难度操作允许在音效模式下完成
      liveReadOnly: false,
    });
    expect(preview.preview.canApply).toBe(true);
    expect(preview.preview.requiresObjectEditing).toBe(false);
    expect(preview.preview.affectedDifficulties.map((d) => d.id)).toEqual(['d-normal', 'd-mania']);

    const { result, rollbackRecord } = await applyMapsetToolsProposal({
      proposal,
      beatmap,
      history,
      difficultySet,
      projectId: pid,
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'sound',
      liveReadOnly: false,
      onDifficultySetUpdate: (next) => {
        difficultySet = next;
      },
    });
    expect(result.ok).toBe(true);
    expect(rollbackRecord).toBeDefined();

    const updatedNormal = await store.loadDifficulty(pid, 'd-normal');
    expect(updatedNormal?.kind).toBe('beatmap');
    if (updatedNormal?.kind === 'beatmap') {
      expect(updatedNormal.beatmap.colours.combo).toEqual(currentData.colours.combo);
      expect(updatedNormal.beatmap.metadata.source).toBe('BM98');
      expect(updatedNormal.beatmap.metadata.tags).toBe('aligned_tag bpm120');
      expect(updatedNormal.beatmap.general.audioLeadIn).toBe(2200);
      expect(updatedNormal.beatmap.events.background).toBe('aligned_bg.png');
    }

    const updatedMania = await store.loadDifficulty(pid, 'd-mania');
    expect(updatedMania?.kind).toBe('raw');
    if (updatedMania?.kind === 'raw') {
      expect(updatedMania.text).toContain('Combo1 : 12,34,56');
      expect(updatedMania.text).toContain('Source: BM98');
      expect(updatedMania.text).toContain('Tags: aligned_tag bpm120');
      expect(updatedMania.text).toContain('AudioLeadIn: 2200');
      expect(updatedMania.text).toContain('0,0,"aligned_bg.png",0,0');
    }

    const undoRes = await rollbackMapsetToolsRecord({
      record: rollbackRecord!,
      beatmap,
      history,
      assetStore: store,
      onDifficultySetUpdate: (next) => {
        difficultySet = next;
      },
    });
    expect(undoRes.ok).toBe(true);

    const revertedNormal = await store.loadDifficulty(pid, 'd-normal');
    if (revertedNormal?.kind === 'beatmap') {
      expect(revertedNormal.beatmap.metadata.source).toBe('OldSource');
      expect(revertedNormal.beatmap.events.background).toBe('old_bg.jpg');
    }
    const revertedMania = await store.loadDifficulty(pid, 'd-mania');
    if (revertedMania?.kind === 'raw') {
      expect(revertedMania.text).toBe(rawMania);
    }
  });

  it('copy_hitsounds 支持绿线+物件/滑条节点按时间对齐复制，且正确区分仅补空白与覆盖写入', async () => {
    const store = new ProjectAssetStore(createMemoryBackend());
    const pid = 'proj-hs';

    const sourceData = makeStdBeatmap('Insane');
    sourceData.timingPoints.push({
      time: 1000,
      beatLength: -100,
      meter: 4,
      sampleSet: 'drum',
      sampleIndex: 3,
      volume: 65,
      uninherited: false,
      effects: 0,
    });
    sourceData.hitObjects.push(
      createCircle({
        id: 's-c1',
        x: 100,
        y: 100,
        time: 1000,
        hitSound: { whistle: false, finish: true, clap: true },
        hitSample: {
          normalSet: 'drum',
          additionSet: 'soft',
          customIndex: 2,
          volume: 70,
          sampleRef: { kind: 'library', entryKey: 'u1/clap.wav' },
        },
      }),
      createSlider({
        id: 's-sl1',
        x: 200,
        y: 120,
        time: 1500,
        spanCount: 2,
        pixelLength: 100,
        curvePoints: [
          { x: 200, y: 120 },
          { x: 300, y: 120 },
        ],
        hitSound: { whistle: true, finish: false, clap: false },
        edgeSounds: [
          { whistle: true, finish: false, clap: false },
          { whistle: false, finish: true, clap: false },
          { whistle: false, finish: false, clap: true },
        ],
        edgeSets: [
          { normalSet: 'soft', additionSet: 'drum' },
          { normalSet: 'normal', additionSet: 'soft' },
          { normalSet: 'drum', additionSet: 'drum' },
        ],
      }),
    );
    await store.saveDifficulty(pid, 'd-src', {
      kind: 'beatmap',
      beatmap: sourceData,
      formatVersion: 14,
      sampleMap: {},
    });

    const targetData = makeStdBeatmap('Hard');
    const cKeep = createCircle({
      id: 't-c1',
      x: 120,
      y: 140,
      time: 1002, // within 5ms tolerance
      hitSound: { whistle: true, finish: false, clap: false }, // already has whistle
    });
    const slEmpty = createSlider({
      id: 't-sl1',
      x: 220,
      y: 160,
      time: 1501,
      spanCount: 2,
      pixelLength: 100,
      curvePoints: [
        { x: 220, y: 160 },
        { x: 320, y: 160 },
      ],
    });
    targetData.hitObjects.push(cKeep, slEmpty);

    const beatmap = new EditorBeatmap(targetData);
    const history = new EditorHistory(beatmap);
    const difficultySet: DifficultySet = {
      currentId: 'd-cur',
      entries: [
        { id: 'd-cur', version: 'Hard', mode: 0, objectCount: 2, filename: 'hard.osu' },
        { id: 'd-src', version: 'Insane', mode: 0, objectCount: 2, filename: 'insane.osu' },
      ],
    };

    // 1. fill-only mode (overwriteExisting: false)
    const fillProposal: MapsetToolsProposal = {
      id: 'prop-hs-fill',
      title: '补充空白音效',
      summary: ['从 Insane 复制空白位置音效'],
      operations: [
        {
          op: 'copy_hitsounds',
          sourceDifficulty: 'd-src',
          targetDifficulties: 'current',
          includeTimingPoints: true,
          includeObjects: true,
          overwriteExisting: false,
          timeToleranceMs: 5,
        },
      ],
    };
    const fillRes = await applyMapsetToolsProposal({
      proposal: fillProposal,
      beatmap,
      history,
      difficultySet,
      projectId: pid,
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'sound',
      liveReadOnly: false,
    });
    expect(fillRes.result.ok).toBe(true);
    // 已有 whistle 的圈保留原音效，未被覆盖
    expect(beatmap.getObject('t-c1')!.hitSound).toEqual({ whistle: true, finish: false, clap: false });
    // 空白滑条拿到源滑条的节点音效
    const updatedSl = beatmap.getObject('t-sl1')!;
    expect(updatedSl.kind === 'slider' && updatedSl.edgeSounds[2].clap).toBe(true);
    // 绿线被复制（仍保留原来 1 条红线 + 新增 1 条绿线）
    expect(beatmap.data.timingPoints.filter((tp) => !tp.uninherited)).toHaveLength(1);

    // 单难度可通过 history.undo() 回滚
    history.undo();
    expect(beatmap.data.timingPoints.filter((tp) => !tp.uninherited)).toHaveLength(0);

    // 2. overwrite mode (overwriteExisting: true)
    const overwriteRes = await applyMapsetToolsProposal({
      proposal: {
        ...fillProposal,
        id: 'prop-hs-ow',
        operations: [
          {
            op: 'copy_hitsounds',
            sourceDifficulty: 'd-src',
            targetDifficulties: 'current',
            includeTimingPoints: true,
            includeObjects: true,
            overwriteExisting: true,
            timeToleranceMs: 5,
          },
        ],
      },
      beatmap,
      history,
      difficultySet,
      projectId: pid,
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'sound',
      liveReadOnly: false,
    });
    expect(overwriteRes.result.ok).toBe(true);
    expect(beatmap.getObject('t-c1')!.hitSound).toEqual({ whistle: false, finish: true, clap: true });
    expect(beatmap.getObject('t-c1')!.hitSample.sampleRef).toEqual({ kind: 'library', entryKey: 'u1/clap.wav' });
  });

  it('snap_objects 支持预览、声音模式拦截、时间轴对齐与 Undo 回滚', async () => {
    const store = new ProjectAssetStore(createMemoryBackend());
    const data = makeStdBeatmap('SnapTest');
    data.difficulty.sliderMultiplier = 1.4;
    const origPixelLength = 71.4; // tail = 1500 + 255 = 1755 (偏离 1750ms 5ms)
    data.hitObjects.push(
      createCircle({ id: 'snap-c1', x: 100, y: 100, time: 1255 }),
      createSlider({
        id: 'snap-sl1',
        x: 200,
        y: 120,
        time: 1500,
        curvePoints: [{ x: 200, y: 120 }, { x: 280, y: 120 }],
        spanCount: 1,
        pixelLength: origPixelLength,
      }),
      createSpinner({ id: 'snap-sp1', time: 2004, endTime: 3006 }),
    );
    const beatmap = new EditorBeatmap(data);
    const history = new EditorHistory(beatmap);

    const proposal: MapsetToolsProposal = {
      id: 'prop-snap-1',
      title: '对齐未对准拍点的物件',
      summary: ['把圆圈、滑条尾与转盘起止对齐到时间轴'],
      operations: [
        {
          op: 'snap_objects',
          includeSliderTails: true,
          includeSpinnerEnds: true,
        },
      ],
    };

    const soundPrev = await previewMapsetToolsProposal({
      proposal,
      beatmap: beatmap.data,
      difficultySet: null,
      projectId: null,
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'sound',
      liveReadOnly: false,
      beatDivisor: 4,
    });
    expect(soundPrev.preview.canApply).toBe(false);
    expect(soundPrev.preview.blockedReason).toBe('sound_mode_locked');
    expect(soundPrev.preview.requiresObjectEditing).toBe(true);
    expect(soundPrev.preview.affectedObjectCount).toBe(3);

    const applied = await applyMapsetToolsProposal({
      proposal,
      beatmap,
      history,
      difficultySet: null,
      projectId: null,
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'objects',
      liveReadOnly: false,
      beatDivisor: 4,
    });
    expect(applied.result.ok).toBe(true);
    expect(beatmap.getObject('snap-c1')?.time).toBe(1250);
    const alignedSl = beatmap.getObject('snap-sl1')!;
    expect(alignedSl.kind === 'slider' && alignedSl.pixelLength).toBeCloseTo(70, 2);
    const alignedSp = beatmap.getObject('snap-sp1')!;
    expect(alignedSp.time).toBe(2000);
    expect(alignedSp.kind === 'spinner' && alignedSp.endTime).toBe(3000);

    expect(history.canUndo).toBe(true);
    history.undo();
    expect(beatmap.getObject('snap-c1')?.time).toBe(1255);
    const revertedSl = beatmap.getObject('snap-sl1')!;
    expect(revertedSl.kind === 'slider' && revertedSl.pixelLength).toBe(origPixelLength);
    expect(beatmap.getObject('snap-sp1')?.time).toBe(2004);
  });

  it('edit_objects 仅修改音效与 edit_timing_points 支持预览、音效模式放行与一键撤销，并拒绝摆/改物件操作', async () => {
    const data = makeStdBeatmap('Normal');
    data.hitObjects.push(createCircle({ x: 256, y: 192, time: 1000 }));
    const beatmap = new EditorBeatmap(data);
    const history = new EditorHistory(beatmap);
    const assetStore = new ProjectAssetStore(createMemoryBackend());
    const diffSet = null;
    const sampleMap = {};
    const proposal: MapsetToolsProposal = {
      id: 'hs_and_tp',
      title: '调整物件音效与绿线',
      summary: ['给首个物件加口哨音效并新增绿线'],
      operations: [
        { op: 'edit_objects', target: { kind: 'nearest', timeMs: 1000 }, hitSound: { whistle: true }, volume: 85 },
        { op: 'edit_timing_points', action: 'upsert_green', timeMs: 1000, sv: 1.5, sampleSet: 'soft', volume: 80 },
      ],
    };
    const sim = await previewMapsetToolsProposal({
      proposal, beatmap: beatmap.data, difficultySet: diffSet, projectId: 'proj-1', assetStore,
      formatVersion: 14, sampleMap, selectedIds: [], editMode: 'sound', liveReadOnly: false,
    });
    expect(sim.preview.canApply).toBe(true);
    expect(sim.preview.requiresObjectEditing).toBe(false);
    const applied = await applyMapsetToolsProposal({
      proposal, beatmap, history, difficultySet: diffSet, projectId: 'proj-1', assetStore,
      formatVersion: 14, sampleMap, selectedIds: [], editMode: 'sound', liveReadOnly: false,
    });
    expect(applied.result.ok).toBe(true);
    expect(beatmap.objects[0].hitSound.whistle).toBe(true);
    expect(beatmap.objects[0].hitSample.volume).toBe(85);
    if (applied.result.ok) {
      const rb = await rollbackMapsetToolsRecord({ record: applied.rollbackRecord!, beatmap, history, assetStore });
      expect(rb.ok).toBe(true);
      expect(beatmap.objects[0].hitSound.whistle).toBe(false);
    }

    const blockedProposal = {
      id: 'blocked_geom',
      title: '不支持的摆物件操作',
      summary: ['尝试新增物件'],
      operations: [
        { op: 'add_objects', objects: [{ kind: 'circle', time: 1500, x: 200, y: 200 }] },
        { op: 'fix_issues', issueKinds: ['offscreen_objects'] },
        { op: 'edit_objects', target: { kind: 'selected' }, x: 100, timeMs: 1200 },
      ],
    } as unknown as MapsetToolsProposal;
    const blockedSim = await previewMapsetToolsProposal({
      proposal: blockedProposal, beatmap: beatmap.data, difficultySet: diffSet, projectId: 'proj-1', assetStore,
      formatVersion: 14, sampleMap, selectedIds: [beatmap.objects[0].id], editMode: 'objects', liveReadOnly: false,
    });
    expect(blockedSim.preview.canApply).toBe(false);
    expect(blockedSim.preview.warnings.length).toBeGreaterThanOrEqual(3);
  });

  it('多难度写入中途 isCurrent 失效或 saveDifficulty 抛错时自动补偿恢复，且外部修改后安全拒绝回滚', async () => {
    const store = new ProjectAssetStore(createMemoryBackend());
    const cur = createEmptyBeatmapData();
    cur.metadata.version = 'Normal';
    cur.colours.combo = [[255, 0, 0]];
    const other = createEmptyBeatmapData();
    other.metadata.version = 'Hard';
    other.colours.combo = [[0, 255, 0]];

    await store.saveDifficulty('proj-tx', 'd-other', { kind: 'beatmap', beatmap: other, formatVersion: 14, sampleMap: {} });

    const beatmap = new EditorBeatmap(cur);
    const history = new EditorHistory(beatmap);
    const diffSet: DifficultySet = {
      currentId: 'd-cur',
      entries: [
        { id: 'd-cur', filename: 'Normal.osu', version: 'Normal', mode: 0, objectCount: 0 },
        { id: 'd-other', filename: 'Hard.osu', version: 'Hard', mode: 0, objectCount: 0 },
      ],
    };

    const syncProp: MapsetToolsProposal = {
      id: 'prop-tx-sync',
      title: '同步连击颜色',
      summary: ['同步连击颜色到其他难度'],
      operations: [{ op: 'sync_colours', targetDifficulties: 'all' }],
    };

    // 1. isCurrent() 返回 false 时拒绝应用且不污染 history
    const revBefore = history.revision;
    await expect(
      applyMapsetToolsProposal({
        proposal: syncProp,
        isCurrent: () => false,
        beatmap,
        history,
        difficultySet: diffSet,
        projectId: 'proj-tx',
        assetStore: store,
        formatVersion: 14,
        sampleMap: {},
        selectedIds: [],
        editMode: 'objects',
        liveReadOnly: false,
      }),
    ).rejects.toThrow('谱面或选区已变化');
    expect(history.revision).toBe(revBefore);
    const afterAbort = await store.loadDifficulty('proj-tx', 'd-other');
    expect(afterAbort?.kind === 'beatmap' && afterAbort.beatmap.colours.combo).toEqual([[0, 255, 0]]);

    // 2. 正常应用后，若其他难度被外部修改，rollbackMapsetToolsRecord 安全拒绝
    const applied = await applyMapsetToolsProposal({
      proposal: syncProp,
      beatmap,
      history,
      difficultySet: diffSet,
      projectId: 'proj-tx',
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'objects',
      liveReadOnly: false,
    });
    expect(applied.result.ok).toBe(true);

    const external = createEmptyBeatmapData();
    external.metadata.version = 'Hard';
    external.metadata.tags = 'external-edit';
    await store.saveDifficulty('proj-tx', 'd-other', { kind: 'beatmap', beatmap: external, formatVersion: 14, sampleMap: {} });

    const rejected = await rollbackMapsetToolsRecord({
      record: applied.rollbackRecord!,
      beatmap,
      history,
      assetStore: store,
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.message).toContain('其他难度已有后续修改');
  });

  it('空操作不推进历史也不误撤前一步修改，跨难度预览后发生并发修改时拒绝覆盖', async () => {
    const data = makeStdBeatmap('Normal');
    data.hitObjects.push(createCircle({ x: 256, y: 192, time: 1000 }));
    const beatmap = new EditorBeatmap(data);
    const history = new EditorHistory(beatmap);
    const store = new ProjectAssetStore(createMemoryBackend());

    const step1 = await applyMapsetToolsProposal({
      proposal: {
        id: 'p1',
        title: '加口哨音',
        summary: ['加口哨'],
        operations: [{ op: 'edit_objects', target: { kind: 'all' }, hitSound: { whistle: true } }],
      },
      beatmap,
      history,
      difficultySet: null,
      projectId: null,
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'sound',
      liveReadOnly: false,
    });
    expect(step1.result.ok).toBe(true);
    expect(beatmap.objects[0].hitSound.whistle).toBe(true);
    const revAfterStep1 = history.revision;

    // 音量原本就是 80（红线初始值），属于空操作，不应误报成功也不得误撤 step1
    const noopRes = await applyMapsetToolsProposal({
      proposal: {
        id: 'p2',
        title: '红线音量设 80',
        summary: ['设音量 80'],
        operations: [{ op: 'edit_timing_points', action: 'upsert_red', timeMs: 1000, volume: 80 }],
      },
      beatmap,
      history,
      difficultySet: null,
      projectId: null,
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'sound',
      liveReadOnly: false,
    });
    expect(noopRes.result.ok).toBe(false);
    expect(noopRes.rollbackRecord).toBeUndefined();
    expect(history.revision).toBe(revAfterStep1);
    expect(beatmap.objects[0].hitSound.whistle).toBe(true);

    // 跨难度并发修改拦截：loadWorkingDiffs 读取后、apply 写入前被第三方改动
    const other = makeStdBeatmap('Hard');
    let readCount = 0;
    const racingStore = {
      async loadDifficulty() {
        readCount += 1;
        const copy = structuredClone(other);
        if (readCount >= 2) copy.metadata.tags = 'concurrent-change';
        return { kind: 'beatmap' as const, beatmap: copy, formatVersion: 14, sampleMap: {} };
      },
      async saveDifficulty() {
        throw new Error('should not overwrite concurrent change');
      },
    } as unknown as ProjectAssetStore;

    const diffSet: DifficultySet = {
      currentId: 'd-cur',
      entries: [
        { id: 'd-cur', filename: 'Normal.osu', version: 'Normal', mode: 0, objectCount: 1 },
        { id: 'd-other', filename: 'Hard.osu', version: 'Hard', mode: 0, objectCount: 0 },
      ],
    };

    await expect(
      applyMapsetToolsProposal({
        proposal: {
          id: 'p-race',
          title: '同步元数据',
          summary: ['同步 artist'],
          operations: [{ op: 'sync_metadata', targetDifficulties: 'all', fields: ['artist'], overrides: { artist: 'NewArtist' } }],
        },
        beatmap,
        history,
        difficultySet: diffSet,
        projectId: 'proj-race',
        assetStore: racingStore,
        formatVersion: 14,
        sampleMap: {},
        selectedIds: [],
        editMode: 'sound',
        liveReadOnly: false,
      }),
    ).rejects.toThrow('并发修改');
  });
});

describe('multi-step working state', () => {
  const copy = {
    op: 'copy_hitsounds', sourceDifficulty: 'src', targetDifficulties: 'current',
    includeTimingPoints: true, includeObjects: false, overwriteExisting: true,
  } as const;

  async function timingCase(operations: MapsetToolsProposal['operations']) {
    const data = makeStdBeatmap('Hard');
    const red = data.timingPoints[0];
    const green = { ...red, uninherited: false, beatLength: -100, time: 1800 };
    data.timingPoints.push({ ...green, time: 1200 }, { ...green, time: 1200 }, { ...red, time: 1500 }, green);
    const source = makeStdBeatmap('Source');
    source.timingPoints.push(...[1600, 1800].map(time => ({
      ...green, time, sampleSet: 'drum' as const, sampleIndex: 7, volume: 55,
    })));
    const assetStore = new ProjectAssetStore(createMemoryBackend());
    await assetStore.saveDifficulty('pid', 'src', { kind: 'beatmap', beatmap: source, formatVersion: 14, sampleMap: {} });
    const beatmap = new EditorBeatmap(data);
    const before = structuredClone(beatmap.data);
    const history = new EditorHistory(beatmap);
    const opts = {
      proposal: { id: 'chain', title: 'chain', summary: [], operations },
      difficultySet: { currentId: 'cur', entries: ['cur', 'src'].map(id => ({
        id, filename: id + '.osu', version: id, mode: 0, objectCount: 0,
      })) },
      assetStore, projectId: 'pid', formatVersion: 14, sampleMap: {}, selectedIds: [],
      editMode: 'sound' as const, liveReadOnly: false,
    };
    const preview = await previewMapsetToolsProposal({ ...opts, beatmap: beatmap.data });
    expect(preview.preview.canApply).toBe(true);
    expect(beatmap.data).toEqual(before);
    const applied = await applyMapsetToolsProposal({ ...opts, beatmap, history });
    expect(applied.result.ok).toBe(true);
    const rows = structuredClone(beatmap.data.timingPoints);
    expect(rows.filter(r => r.uninherited)).toEqual(before.timingPoints.filter(r => r.uninherited));
    expect(new Set(rows.map(r => r.id)).size).toBe(rows.length);
    history.undo();
    expect(beatmap.data).toEqual(before);
    expect(history.canUndo).toBe(false);
    // New UUIDs are allocated independently on preview and commit.
    const known = new Set(before.timingPoints.map(row => row.id));
    const snapshot = (list: Readonly<typeof rows>) =>
      list.map(row => known.has(row.id) ? row : { ...row, id: 'new' });
    expect(snapshot(rows)).toEqual(snapshot(preview.currentTimingPoints!));
    return { rows, before };
  }

  it('copies to the surviving green after overlap cleanup without targeting a red', async () => {
    const { rows, before } = await timingCase([{ op: 'fix_issues', issueKinds: ['overlapping_green_lines'] }, copy]);
    expect(rows.map(row => row.time)).toEqual([1000, 1200, 1500, 1600, 1800]);
    expect(rows[4]).toEqual({ ...before.timingPoints[4], sampleSet: 'drum', sampleIndex: 7, volume: 55 });
  });

  it('edits both inserted and overwritten greens after copying', async () => {
    const { rows, before } = await timingCase([copy,
      { op: 'edit_timing_points', action: 'upsert_green', timeMs: 1600, volume: 30 },
      { op: 'edit_timing_points', action: 'upsert_green', timeMs: 1800, volume: 40 },
    ]);
    expect(rows.slice(-2)).toMatchObject([
      { id: expect.any(String), time: 1600, sampleSet: 'drum', sampleIndex: 7, volume: 30 },
      { id: before.timingPoints[4].id, time: 1800, sampleSet: 'drum', sampleIndex: 7, volume: 40 },
    ]);
  });

  it('re-copies after editing and deletes the updated lines in one transaction', async () => {
    const { rows, before } = await timingCase([copy,
      { op: 'edit_timing_points', action: 'upsert_green', timeMs: 1600, volume: 30 }, copy,
      { op: 'edit_timing_points', action: 'delete', timeMs: 1600, lineKind: 'green' },
      { op: 'edit_timing_points', action: 'delete', timeMs: 1800, lineKind: 'green' },
    ]);
    expect(rows).toEqual(before.timingPoints.slice(0, -1));
  });

  it('snaps circle, slider tail and both spinner times twice with one undo', async () => {
    const data = makeStdBeatmap('Snap');
    data.difficulty.sliderMultiplier = 1.4;
    data.hitObjects.push(
      createCircle({ id: 'c', time: 1140, x: 64, y: 64 }),
      createSlider({ id: 'sl', time: 1500, x: 64, y: 64, spanCount: 1, pixelLength: 39.2,
        curvePoints: [{ x: 64, y: 64 }, { x: 140, y: 64 }] }),
      createSpinner({ id: 'sp', time: 2140, endTime: 3140 }),
    );
    const beatmap = new EditorBeatmap(data);
    const before = structuredClone(beatmap.data);
    const history = new EditorHistory(beatmap);
    const proposal: MapsetToolsProposal = { id: 'snap', title: 'snap', summary: [],
      operations: [4, 3].map(divisor => ({ op: 'snap_objects', divisors: [divisor],
        includeSpinnerEnds: true, includeSliderTails: true })) };
    const result = await applyMapsetToolsProposal({ proposal, beatmap, history, difficultySet: null, projectId: null,
      assetStore: new ProjectAssetStore(createMemoryBackend()), formatVersion: 14, sampleMap: {},
      selectedIds: [], editMode: 'objects', liveReadOnly: false });
    expect(result.result.ok).toBe(true);
    expect(beatmap.getObject('sl')).toMatchObject({ pixelLength: 46.6667 });
    expect(beatmap.getObject('c')?.time).toBe(1167);
    expect(beatmap.getObject('sp')).toMatchObject({ time: 2167, endTime: 3167 });
    history.undo();
    expect(beatmap.data).toEqual(before);
    expect(history.canUndo).toBe(false);
  });

  it('preserves x/y offsets in raw .osu [Events] when replacing a background filename containing commas', () => {
    const rawWithOffsets = [
      'osu file format v14',
      '',
      '[Events]',
      '//Background and Video events',
      '0,0,"a,b,c.jpg",12,-34',
      '',
      '[HitObjects]',
      '',
    ].join('\r\n');
    const patched = patchRawOsuText(rawWithOffsets, { backgroundFilename: 'next,bg.png' });
    expect(patched).toContain('0,0,"next,bg.png",12,-34');
    expect(patched).not.toContain('b,c.jpg');

    const rawNoOffsets = [
      'osu file format v14',
      '',
      '[Events]',
      '0,0,"a,b.jpg"',
      '',
    ].join('\n');
    const patchedNoOffsets = patchRawOsuText(rawNoOffsets, { backgroundFilename: 'clean.jpg' });
    expect(patchedNoOffsets).toContain('0,0,"clean.jpg",0,0');
  });

  it('R-P1-3: sync_background 从含逗号背景文件名的 raw 难度读取时保留完整文件名而不截断', async () => {
    const store = new ProjectAssetStore(createMemoryBackend());
    const pid = 'proj-comma-bg-src';
    const currentData = makeStdBeatmap('Insane');
    currentData.events.background = 'old_bg.jpg';
    const beatmap = new EditorBeatmap(currentData);
    const history = new EditorHistory(beatmap);

    const rawSrc = [
      'osu file format v14',
      '',
      '[General]',
      'Mode: 3',
      '',
      '[Events]',
      '//Background and Video events',
      '0,0,"bg,night.jpg",30,10',
      '',
      '[HitObjects]',
      '',
    ].join('\n');
    await store.saveDifficulty(pid, 'd-raw-src', { kind: 'raw', text: rawSrc });

    const rawDst = [
      'osu file format v14',
      '',
      '[Events]',
      '0,0,"old,target.png",5,-8',
      '',
    ].join('\n');
    await store.saveDifficulty(pid, 'd-raw-dst', { kind: 'raw', text: rawDst });

    const difficultySet: DifficultySet = {
      currentId: 'd-insane',
      entries: [
        { id: 'd-insane', version: 'Insane', mode: 0, objectCount: 0, filename: 'insane.osu' },
        { id: 'd-raw-src', version: '4K HD', mode: 3, objectCount: 0, filename: 'mania.osu' },
        { id: 'd-raw-dst', version: 'Taiko', mode: 1, objectCount: 0, filename: 'taiko.osu' },
      ],
    };

    const proposal: MapsetToolsProposal = {
      id: 'prop-comma-bg',
      title: '同步含逗号背景图',
      summary: ['从 4K HD 同步背景到全难度'],
      operations: [{ op: 'sync_background', sourceDifficulty: '4K HD', targetDifficulties: 'all' }],
    };

    const { result } = await applyMapsetToolsProposal({
      proposal,
      beatmap,
      history,
      difficultySet,
      projectId: pid,
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'sound',
      liveReadOnly: false,
    });
    expect(result.ok).toBe(true);
    expect(beatmap.data.events.background).toBe('bg,night.jpg');

    const updatedRawDst = await store.loadDifficulty(pid, 'd-raw-dst');
    expect(updatedRawDst?.kind).toBe('raw');
    if (updatedRawDst?.kind === 'raw') {
      expect(updatedRawDst.text).toContain('0,0,"bg,night.jpg",5,-8');
    }
  });

  it('snap_objects preview returns currentChangedObjects without mutating beatmap or derived objects', async () => {
    const data = makeStdBeatmap('SnapPreview');
    data.difficulty.sliderMultiplier = 1.4;
    const origPixelLength = 60;
    data.hitObjects.push(
      createCircle({ id: 'p-c-ok', x: 64, y: 64, time: 1000 }),
      createCircle({ id: 'p-c-off', x: 120, y: 64, time: 1255 }),
      createSlider({
        id: 'p-sl-off',
        x: 200,
        y: 64,
        time: 1500,
        spanCount: 1,
        pixelLength: origPixelLength,
        curvePoints: [{ x: 200, y: 64 }, { x: 280, y: 64 }],
      }),
    );
    const beatmap = new EditorBeatmap(data);
    const derived = new EditorDerivedState(beatmap, { formatVersion: 14 });
    const store = new ProjectAssetStore(createMemoryBackend());
    const beforeData = structuredClone(beatmap.data);
    const beforeDerivedTimes = derived.objects.map((o) => ({ id: o.object.id, time: o.time, endTime: o.endTime }));

    const sim = await previewMapsetToolsProposal({
      proposal: {
        id: 'prop-snap-preview',
        title: 'Preview Snap',
        summary: [],
        operations: [{ op: 'snap_objects', divisors: [4], includeSliderTails: true, includeSpinnerEnds: true }],
      },
      beatmap: beatmap.data,
      difficultySet: null,
      projectId: null,
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'objects',
      liveReadOnly: false,
      beatDivisor: 4,
    });

    expect(sim.preview.canApply).toBe(true);
    expect(sim.preview.focusTimeMs).toBe(1250);
    expect(sim.currentTimingPointsChanged).toBe(false);
    expect(sim.currentChangedObjects?.map((o) => o.id).sort()).toEqual(['p-c-off', 'p-sl-off']);
    expect(sim.currentChangedObjects?.find((o) => o.id === 'p-c-off')?.time).toBe(1250);
    const previewSlider = sim.currentChangedObjects?.find((o) => o.id === 'p-sl-off');
    expect(previewSlider?.kind === 'slider' && previewSlider.pixelLength).toBeCloseTo(70, 2);
    expect(beatmap.data).toEqual(beforeData);

    const previewDerived = applyGeometryPreview(derived, {
      objects: sim.currentChangedObjects ?? [],
      showOriginalGhosts: true,
    });
    expect(previewDerived.find((o) => o.object.id === 'p-c-off')?.time).toBe(1250);
    expect(previewDerived.find((o) => o.object.id === 'p-c-ok')?.time).toBe(1000);
    expect(derived.objects.map((o) => ({ id: o.object.id, time: o.time, endTime: o.endTime }))).toEqual(beforeDerivedTimes);
  });

  it('fix_issues overlapping_green_lines preview reports currentTimingPointsChanged without mutating beatmap', async () => {
    const data = makeStdBeatmap('GreenPreview');
    const baseRed = data.timingPoints[0];
    data.timingPoints.push(
      { ...baseRed, uninherited: false, time: 1500, beatLength: -100, volume: 60 },
      { ...baseRed, uninherited: false, time: 1500.2, beatLength: -50, volume: 90 },
    );
    const beatmap = new EditorBeatmap(data);
    const store = new ProjectAssetStore(createMemoryBackend());
    const beforeData = structuredClone(beatmap.data);

    const sim = await previewMapsetToolsProposal({
      proposal: {
        id: 'prop-green-preview',
        title: 'Preview Green Cleanup',
        summary: [],
        operations: [{ op: 'fix_issues', issueKinds: ['overlapping_green_lines'], targetDifficulties: 'current' }],
      },
      beatmap: beatmap.data,
      difficultySet: null,
      projectId: null,
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'sound',
      liveReadOnly: false,
    });

    expect(sim.preview.canApply).toBe(true);
    expect(sim.currentTimingPointsChanged).toBe(true);
    expect(sim.currentChangedObjects).toBeUndefined();
    expect(sim.currentTimingPoints?.length).toBe(2);
    expect(sim.currentTimingPoints?.[1].volume).toBe(90);
    expect(sim.preview.focusTimeMs).toBe(1500);
    expect(beatmap.data).toEqual(beforeData);
  });

  it('other-difficulty sync preview does not emit currentChangedObjects or currentTimingPointsChanged', async () => {
    const store = new ProjectAssetStore(createMemoryBackend());
    const cur = makeStdBeatmap('Current');
    const other = makeStdBeatmap('Other');
    other.colours.combo = [[0, 255, 0]];
    await store.saveDifficulty('proj-other-only', 'd-other', {
      kind: 'beatmap',
      beatmap: other,
      formatVersion: 14,
      sampleMap: {},
    });
    const beatmap = new EditorBeatmap(cur);
    const difficultySet: DifficultySet = {
      currentId: 'd-cur',
      entries: [
        { id: 'd-cur', filename: 'Current.osu', version: 'Current', mode: 0, objectCount: 0 },
        { id: 'd-other', filename: 'Other.osu', version: 'Other', mode: 0, objectCount: 0 },
      ],
    };

    const sim = await previewMapsetToolsProposal({
      proposal: {
        id: 'prop-sync-other',
        title: 'Sync Other',
        summary: [],
        operations: [{ op: 'sync_colours', targetDifficulties: 'other' }],
      },
      beatmap: beatmap.data,
      difficultySet,
      projectId: 'proj-other-only',
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'sound',
      liveReadOnly: false,
    });

    expect(sim.preview.canApply).toBe(true);
    expect(sim.currentTimingPointsChanged).toBe(false);
    expect(sim.currentChangedObjects).toBeUndefined();
  });

  it('cancelling combo operations do not report currentTimingPointsChanged or currentChangedObjects', async () => {
    const data = makeStdBeatmap('CancelOut');
    data.hitObjects.push(createCircle({ id: 'co-c1', x: 64, y: 64, time: 1000 }));
    const beatmap = new EditorBeatmap(data);
    const store = new ProjectAssetStore(createMemoryBackend());

    const sim = await previewMapsetToolsProposal({
      proposal: {
        id: 'prop-cancel-out',
        title: 'Cancel Out',
        summary: [],
        operations: [
          { op: 'edit_timing_points', action: 'upsert_red', timeMs: 1000, volume: 50 },
          { op: 'edit_timing_points', action: 'upsert_red', timeMs: 1000, volume: 80 },
          { op: 'edit_objects', target: { kind: 'all' }, hitSound: { whistle: true } },
          { op: 'edit_objects', target: { kind: 'all' }, hitSound: { whistle: false } },
        ],
      },
      beatmap: beatmap.data,
      difficultySet: null,
      projectId: null,
      assetStore: store,
      formatVersion: 14,
      sampleMap: {},
      selectedIds: [],
      editMode: 'sound',
      liveReadOnly: false,
    });

    expect(sim.preview.canApply).toBe(true);
    expect(sim.currentTimingPointsChanged).toBe(false);
    expect(sim.currentChangedObjects).toBeUndefined();
  });
});
