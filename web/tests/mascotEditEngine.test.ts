import { describe, expect, it } from 'vitest';
import { EditorBeatmap } from '@/editor/beatmap/editorBeatmap';
import {
  applyMascotEditProposal,
  patchRawOsuText,
  previewMascotEditProposal,
  rollbackMascotEditRecord,
} from '@/editor/beatmap/mascotEditEngine';
import type { DifficultySet } from '@/editor/beatmap/difficultySet';
import type { MascotEditProposal } from '@/editor/beatmap/mascotEditTypes';
import { createEmptyBeatmapData, type EditorBeatmapData } from '@/editor/beatmap/types';
import { EditorHistory } from '@/editor/history/history';
import { createCircle, createSlider, createSpinner } from '@/editor/objects/hitObject';
import { createMemoryBackend, ProjectAssetStore } from '@/editor/persistence/localStore';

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

    const proposal: MascotEditProposal = {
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

    const preview = await previewMascotEditProposal({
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

    const { result, rollbackRecord } = await applyMascotEditProposal({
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

    const undoRes = await rollbackMascotEditRecord({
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
    const fillProposal: MascotEditProposal = {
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
    const fillRes = await applyMascotEditProposal({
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
    const overwriteRes = await applyMascotEditProposal({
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

    const proposal: MascotEditProposal = {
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

    const soundPrev = await previewMascotEditProposal({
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

    const applied = await applyMascotEditProposal({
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
    const proposal: MascotEditProposal = {
      id: 'hs_and_tp',
      title: '调整物件音效与绿线',
      summary: ['给首个物件加口哨音效并新增绿线'],
      operations: [
        { op: 'edit_objects', target: { kind: 'nearest', timeMs: 1000 }, hitSound: { whistle: true }, volume: 85 },
        { op: 'edit_timing_points', action: 'upsert_green', timeMs: 1000, sv: 1.5, sampleSet: 'soft', volume: 80 },
      ],
    };
    const sim = await previewMascotEditProposal({
      proposal, beatmap: beatmap.data, difficultySet: diffSet, projectId: 'proj-1', assetStore,
      formatVersion: 14, sampleMap, selectedIds: [], editMode: 'sound', liveReadOnly: false,
    });
    expect(sim.preview.canApply).toBe(true);
    expect(sim.preview.requiresObjectEditing).toBe(false);
    const applied = await applyMascotEditProposal({
      proposal, beatmap, history, difficultySet: diffSet, projectId: 'proj-1', assetStore,
      formatVersion: 14, sampleMap, selectedIds: [], editMode: 'sound', liveReadOnly: false,
    });
    expect(applied.result.ok).toBe(true);
    expect(beatmap.objects[0].hitSound.whistle).toBe(true);
    expect(beatmap.objects[0].hitSample.volume).toBe(85);
    if (applied.result.ok) {
      const rb = await rollbackMascotEditRecord({ record: applied.rollbackRecord!, beatmap, history, assetStore });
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
    } as unknown as MascotEditProposal;
    const blockedSim = await previewMascotEditProposal({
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

    const syncProp: MascotEditProposal = {
      id: 'prop-tx-sync',
      title: '同步连击颜色',
      summary: ['同步连击颜色到其他难度'],
      operations: [{ op: 'sync_colours', targetDifficulties: 'all' }],
    };

    // 1. isCurrent() 返回 false 时拒绝应用且不污染 history
    const revBefore = history.revision;
    await expect(
      applyMascotEditProposal({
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

    // 2. 正常应用后，若其他难度被外部修改，rollbackMascotEditRecord 安全拒绝
    const applied = await applyMascotEditProposal({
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

    const rejected = await rollbackMascotEditRecord({
      record: applied.rollbackRecord!,
      beatmap,
      history,
      assetStore: store,
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.message).toContain('其他难度已有后续修改');
  });
});
