import { describe, expect, it } from 'vitest';
import { createEmptyBeatmapData } from '@/editor/beatmap/types';
import { EDITOR_MODAL_ATTR } from '@/editor/editorModal';
import { createMemoryBackend, ProjectAssetStore } from '@/editor/persistence/localStore';
import {
  buildBatchDeleteConfirmMessage,
  collectBeatmapFileItems,
  filterBeatmapFileItems,
  formatFileBytes,
  isPreviewableAudioFilename,
  isPreviewableImageFilename,
  MAX_AUDIO_TRACK_BYTES,
  resolveBeatmapFileSelectionToggle,
  resolveStoredBackground,
  sanitizeUploadedBeatmapFilename,
  validateReplacementAudioFile,
} from '@/editor/persistence/beatmapFiles';

describe('beatmapFiles 校验与资源管理器逻辑', () => {
  it('拦截危险扩展名、路径穿越、Windows 保留设备名、原型键与超长文件名', () => {
    expect(sanitizeUploadedBeatmapFilename('payload.svg').ok).toBe(false);
    expect(sanitizeUploadedBeatmapFilename('evil.html').ok).toBe(false);
    expect(sanitizeUploadedBeatmapFilename('run.exe').ok).toBe(false);
    expect(sanitizeUploadedBeatmapFilename('diff.osu').ok).toBe(false);
    expect(sanitizeUploadedBeatmapFilename('../../CON.wav').ok).toBe(false);
    expect(sanitizeUploadedBeatmapFilename('nul.png').ok).toBe(false);
    expect(sanitizeUploadedBeatmapFilename('__proto__.png').ok).toBe(false);
    expect(sanitizeUploadedBeatmapFilename(`${'a'.repeat(190)}.png`).ok).toBe(false);

    expect(sanitizeUploadedBeatmapFilename('folder/bg\x07:?.jpg')).toEqual({
      ok: true,
      filename: 'bg.jpg',
      ext: 'jpg',
      kind: 'image',
    });
    expect(sanitizeUploadedBeatmapFilename('soft-hitclap2.wav')).toEqual({
      ok: true,
      filename: 'soft-hitclap2.wav',
      ext: 'wav',
      kind: 'sample',
    });
    expect(sanitizeUploadedBeatmapFilename('story.osb')).toEqual({
      ok: true,
      filename: 'story.osb',
      ext: 'osb',
      kind: 'other',
    });
  });

  it('严格限制 SVG 不可用于图片缩略图预览', () => {
    expect(isPreviewableImageFilename('bg.jpg')).toBe(true);
    expect(isPreviewableImageFilename('bg.png')).toBe(true);
    expect(isPreviewableImageFilename('bg.svg')).toBe(false);
    expect(isPreviewableAudioFilename('hit.ogg')).toBe(true);
    expect(isPreviewableAudioFilename('hit.js')).toBe(false);
  });

  it('校验主音轨替换文件的类型与大小上下限', () => {
    expect(validateReplacementAudioFile({ name: 'audio.mp3', size: 1024 })).toEqual({
      ok: true,
      filename: 'audio.mp3',
    });
    expect(validateReplacementAudioFile({ name: 'bg.png', size: 1024 }).ok).toBe(false);
    expect(validateReplacementAudioFile({ name: 'audio.mp3', size: 0 }).ok).toBe(false);
    expect(validateReplacementAudioFile({ name: 'audio.mp3', size: MAX_AUDIO_TRACK_BYTES + 1 }).ok).toBe(false);
  });

  it('收集并标注受保护项（当前难度/主音轨）与可删除项，支持按类/关键词过滤', async () => {
    const store = new ProjectAssetStore(createMemoryBackend());
    const pid = 'p_files_test';
    const beatmap = createEmptyBeatmapData();
    beatmap.general.audioFilename = 'audio.mp3';
    beatmap.events.background = 'bg.jpg';
    beatmap.metadata.version = 'Normal';
    beatmap.sampleFiles['soft-hitclap'] = { kind: 'embedded', filename: 'soft-hitclap.wav' };

    const sibling = createEmptyBeatmapData();
    sibling.metadata.version = 'Hard';

    await store.saveAudio(pid, 'audio.mp3', new Blob([new Uint8Array(120)], { type: 'audio/mpeg' }));
    await store.saveBackground(pid, 'bg.jpg', new Blob([new Uint8Array(64)], { type: 'image/jpeg' }));
    await store.saveBackgroundFile(pid, 'alt.png', new Blob([new Uint8Array(32)], { type: 'image/png' }));
    await store.saveEmbeddedSample(pid, 'soft-hitclap.wav', new Blob([new Uint8Array(48)], { type: 'audio/wav' }));
    await store.saveExtraFile(pid, 'sb.osb', new Blob(['[Events]\n'], { type: 'text/plain' }));
    await store.saveDifficulty(pid, 'd2', { kind: 'beatmap', beatmap: sibling, formatVersion: 14, sampleMap: {} });

    const items = await collectBeatmapFileItems({
      projectId: pid,
      beatmap,
      difficultySet: {
        currentId: 'd1',
        entries: [
          { id: 'd1', version: 'Normal', mode: 0, objectCount: 0, filename: 'Artist - Title (Mapper) [Normal].osu' },
          { id: 'd2', version: 'Hard', mode: 0, objectCount: 0, filename: 'Artist - Title (Mapper) [Hard].osu' },
        ],
      },
      trackName: 'audio.mp3',
      sampleMap: {},
      embeddedNames: ['soft-hitclap.wav'],
      extraFiles: ['sb.osb'],
      assetStore: store,
    });

    const curOsu = items.find((i) => i.difficultyId === 'd1');
    const siblingOsu = items.find((i) => i.difficultyId === 'd2');
    const mainAudio = items.find((i) => i.kind === 'audio-track');
    const curBg = items.find((i) => i.filename === 'bg.jpg');
    const altImg = items.find((i) => i.filename === 'alt.png');
    const sample = items.find((i) => i.filename === 'soft-hitclap.wav');
    const extra = items.find((i) => i.filename === 'sb.osb');

    expect(curOsu?.isProtected).toBe(true);
    expect(siblingOsu?.isProtected).toBe(false);
    expect(mainAudio?.isProtected).toBe(true);
    expect(mainAudio?.canPreviewAudio).toBe(true);
    expect(curBg?.isCurrentBackground).toBe(true);
    expect(curBg?.canPreviewImage).toBe(true);
    expect(altImg?.isCurrentBackground).toBe(false);
    expect(sample?.isReferenced).toBe(true);
    expect(extra?.kind).toBe('extra');

    expect(filterBeatmapFileItems(items, 'image', '')).toHaveLength(2);
    expect(filterBeatmapFileItems(items, 'all', 'clap')).toHaveLength(1);
    expect(formatFileBytes(512)).toBe('512 B');
    expect(formatFileBytes(null)).toBe('—');

    await store.deleteBackground(pid);
    expect(await store.loadBackground(pid)).toBeNull();
    await store.deleteBackgroundFile(pid, 'alt.png');
    expect(await store.listBackgroundFiles(pid)).toHaveLength(0);
    await store.deleteDifficulty(pid, 'd2');
    expect(await store.loadDifficulty(pid, 'd2')).toBeNull();
    await store.deleteExtraFile(pid, 'sb.osb');
    expect(await store.listExtraFiles(pid)).toEqual([]);
  });

  it('resolveStoredBackground 不对空背景名兜底，按 exact -> mainBg -> extra 解析并确认模态属性常量', async () => {
    expect(EDITOR_MODAL_ATTR).toBe('data-editor-modal');

    const store = new ProjectAssetStore(createMemoryBackend());
    const pid = 'p_bg_resolve';
    await store.saveBackground(pid, 'main.jpg', new Blob([new Uint8Array(10)], { type: 'image/jpeg' }));
    await store.saveBackgroundFile(pid, 'diff2.png', new Blob([new Uint8Array(12)], { type: 'image/png' }));
    await store.saveExtraFile(pid, 'extra.webp', new Blob([new Uint8Array(14)], { type: 'image/webp' }));

    expect(await resolveStoredBackground(store, pid, undefined)).toBeNull();
    expect(await resolveStoredBackground(store, pid, '   ')).toBeNull();
    expect((await resolveStoredBackground(store, pid, 'main.jpg'))?.filename).toBe('main.jpg');
    expect((await resolveStoredBackground(store, pid, 'diff2.png'))?.filename).toBe('diff2.png');
    expect((await resolveStoredBackground(store, pid, 'extra.webp'))?.filename).toBe('extra.webp');
    expect(await resolveStoredBackground(store, pid, 'missing.jpg')).toBeNull();
  });

  it('支持图谱文件单选、Shift 连选与批量删除确认文案生成', () => {
    const ids = ['f1', 'f2', 'f3', 'f4'];
    const r1 = resolveBeatmapFileSelectionToggle(ids, new Set(), null, 'f2', false);
    expect(r1).toEqual({ selected: new Set(['f2']), anchorId: 'f2' });

    const r2 = resolveBeatmapFileSelectionToggle(ids, r1.selected, r1.anchorId, 'f4', true);
    expect(r2).toEqual({ selected: new Set(['f2', 'f3', 'f4']), anchorId: 'f2' });

    const r3 = resolveBeatmapFileSelectionToggle(ids, r2.selected, r2.anchorId, 'f3', false);
    expect(r3).toEqual({ selected: new Set(['f2', 'f4']), anchorId: 'f3' });

    expect(resolveBeatmapFileSelectionToggle(ids, r3.selected, r3.anchorId, 'protected', false)).toEqual({
      selected: new Set(['f2', 'f4']),
      anchorId: 'f3',
    });

    const msg = buildBatchDeleteConfirmMessage([
      {
        id: 'osu:d2',
        filename: 'Hard.osu',
        kind: 'osu',
        category: 'beatmap',
        size: 100,
        isProtected: false,
        canPreviewImage: false,
        canPreviewAudio: false,
      },
      {
        id: 'sample:a.wav',
        filename: 'a.wav',
        kind: 'sample',
        category: 'sample',
        size: 100,
        isProtected: false,
        isReferenced: true,
        canPreviewImage: false,
        canPreviewAudio: true,
      },
      {
        id: 'background:bg.jpg',
        filename: 'bg.jpg',
        kind: 'background',
        category: 'image',
        size: 100,
        isProtected: false,
        isCurrentBackground: true,
        canPreviewImage: true,
        canPreviewAudio: false,
      },
    ]);
    expect(msg).toContain('批量移除这 3 个文件');
    expect(msg).toContain('1 个谱面难度');
    expect(msg).toContain('1 个已引用音效');
    expect(msg).toContain('当前背景');
  });
});
