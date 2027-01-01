import { describe, expect, it } from 'vitest';
import { CloudJsonBudget, CLOUD_MAX_JSON_BYTES, CLOUD_MAX_MANIFEST_BYTES, CLOUD_MAX_THUMBNAIL_BYTES, cloudManifestReferences, extractCloudSaveMeta, parseCloudJson, validateCloudBudget, validateCloudManifest, validateCloudManifestForSave } from '@/editor/cloud/cloudManifestPolicy';

const sha = 'a'.repeat(64);
const manifestSha = 'b'.repeat(64);
const thumbSha = 'c'.repeat(64);
function manifest() {
  return { v: 1, project: { id: 'p', beatmap: {}, difficultySet: { currentId: 'main', entries: [
    { id: 'main', version: 'Main', filename: 'one/same.osu', mode: 0, objectCount: 0 },
    { id: 'other', version: 'Other', filename: 'two/same.osu', mode: 3, objectCount: 0 },
  ] } }, audio: null, background: null, backgroundFiles: [], embeddedSamples: [{ filename: 'hit.wav', sha }, { filename: 'hit.wav', sha }], difficulties: [{ id: 'other', sha }] };
}

describe('云端清单资源预算', () => {
  it('缩略图参与引用保留和独立的 512 KiB 预算，旧清单和 null 仍可读取', () => {
    const m = { ...manifest(), thumbnail: { filename: '.hsb-thumb.webp', sha: thumbSha } };
    expect(cloudManifestReferences(m)).toContain(thumbSha);
    expect(cloudManifestReferences({ ...m, thumbnail: null })).not.toContain(thumbSha);
    expect(CLOUD_MAX_THUMBNAIL_BYTES).toBe(512 * 1024);
    const sizes = new Map([[sha, 40], [manifestSha, 100], [thumbSha, 512 * 1024]]);
    expect(() => validateCloudBudget(m, manifestSha, sizes)).not.toThrow();
    sizes.set(thumbSha, 512 * 1024 + 1);
    expect(() => validateCloudBudget(m, manifestSha, sizes)).toThrow(expect.objectContaining({ status: 413 }));
    sizes.delete(thumbSha);
    expect(() => validateCloudBudget(m, manifestSha, sizes)).toThrow();
    expect(() => validateCloudManifest({ ...m, thumbnail: { filename: 'x', sha: 'bad' } })).toThrow();
  });

  it('摘要修剪 metadata，按背景文件名去重，同时统计难度与所有实际谱面文件', () => {
    const m = manifest();
    const firstBackground = { filename: 'BG.jpg', sha };
    const data = {
      ...m,
      project: { ...m.project, beatmap: { metadata: { title: ' Song ', artist: ' Art ', creator: ' Mapper ', version: ' Hard ', titleUnicode: ' 歌 ', artistUnicode: ' 者 ' } } },
      audio: { filename: 'track.mp3', sha },
      background: firstBackground,
      backgroundFiles: [{ filename: 'bg.JPG', sha: manifestSha }, { filename: 'Other.jpg', sha }],
      extraFiles: [{ filename: 'story.osb', sha }],
      thumbnail: { filename: 'preview.webp', sha: thumbSha },
    };
    expect(extractCloudSaveMeta(data)).toEqual({ title: 'Song', artist: 'Art', creator: 'Mapper', version: 'Hard', titleUnicode: '歌', artistUnicode: '者', difficultyCount: 2, fileCount: 8, thumbSha, backgroundSha: sha });
    expect(extractCloudSaveMeta({ ...data, project: { ...m.project, difficultySet: null }, background: null, thumbnail: undefined })).toEqual({
      title: '', artist: '', creator: '', version: '', difficultyCount: 1, fileCount: 7, thumbSha: null, backgroundSha: manifestSha,
    });
  });

  it('重复SHA、重复音效名、同basename不同难度路径和缺失兄弟资产可兼容', () => {
    const m = manifest();
    expect(() => validateCloudBudget(m, manifestSha, new Map([[sha, 100], [manifestSha, 1000]]))).not.toThrow();
    m.difficulties = [];
    expect(() => validateCloudManifest(m)).not.toThrow();
  });

  it('允许读取旧版本，但拒绝新存档缺少所声明的必需资产', () => {
    const m = manifest();
    expect(() => validateCloudManifestForSave(m)).not.toThrow();
    expect(() => validateCloudManifestForSave({ ...m, difficulties: [] })).toThrow();
    for (const missing of [{ audioRef: { filename: 'track.mp3' } }, { embeddedSamples: ['missing.wav'] }, { extraFiles: ['story.osb'] }]) {
      const broken = { ...m, project: { ...m.project, ...missing } };
      expect(() => validateCloudManifestForSave(broken)).toThrow();
      expect(() => validateCloudManifest(broken)).not.toThrow();
    }
  });

  it.each(['orphan', 'main', 'duplicate'])('拒绝%s难度引用', (kind) => {
    const m = manifest();
    if (kind === 'duplicate') m.difficulties.push({ id: 'other', sha });
    else m.difficulties[0].id = kind;
    expect(() => validateCloudManifest(m)).toThrow('格式不对');
  });

  it('拒绝没有current或重复metadata ID的难度集', () => {
    const m = manifest();
    m.project.difficultySet.currentId = 'absent';
    expect(() => validateCloudManifest(m)).toThrow();
    m.project.difficultySet.currentId = 'main';
    m.project.difficultySet.entries.push(m.project.difficultySet.entries[0]);
    expect(() => validateCloudManifest(m)).toThrow();
  });

  it('校验 difficultySet 条目的可选 stars 字段', () => {
    const m = manifest();
    expect(() =>
      validateCloudManifest({
        ...m,
        project: {
          ...m.project,
          difficultySet: {
            ...m.project.difficultySet,
            entries: [
              { ...m.project.difficultySet.entries[0], stars: 4.5 },
              { ...m.project.difficultySet.entries[1], stars: null },
            ],
          },
        },
      }),
    ).not.toThrow();
    expect(() =>
      validateCloudManifest({
        ...m,
        project: {
          ...m.project,
          difficultySet: {
            ...m.project.difficultySet,
            entries: [
              { ...m.project.difficultySet.entries[0], stars: '4.5' },
              m.project.difficultySet.entries[1],
            ],
          },
        },
      }),
    ).toThrow();
  });

  it('每次重复引用都计JSON展开费用，同时计算主清单', () => {
    const m = manifest();
    m.project.difficultySet.entries.push({ ...m.project.difficultySet.entries[1], id: 'third' });
    m.difficulties.push({ id: 'third', sha });
    const sizes = new Map([[manifestSha, 1], [sha, CLOUD_MAX_JSON_BYTES / 2]]);
    expect(() => validateCloudBudget(m, manifestSha, sizes)).toThrow('安全加载限制');
  });

  it('命名资源计展开大小并拒绝未授权清单引用', () => {
    const m = manifest();
    m.difficulties = [];
    m.embeddedSamples = Array.from({ length: 30 }, (_, i) => ({ filename: `hit${i}.wav`, sha }));
    expect(() => validateCloudBudget(m, manifestSha, new Map([[manifestSha, 1000], [sha, 50 * 1024 * 1024]]))).toThrow('安全加载限制');
    expect(() => validateCloudBudget(m, manifestSha, new Map([[manifestSha, 1000]]))).toThrow('格式不对');
  });

  it('引用数量受限，未知字段同样受JSON深度和节点总量限制', () => {
    const m = manifest();
    m.embeddedSamples = Array.from({ length: 5001 }, () => ({ filename: 'same', sha }));
    expect(() => validateCloudManifest(m)).toThrow('安全加载限制');
    let nested: unknown = 0;
    for (let i = 0; i < 66; i++) nested = { nested };
    expect(() => validateCloudManifest({ ...manifest(), unknown: nested })).toThrow('安全加载限制');
    const budget = new CloudJsonBudget();
    budget.consume(new Array(1_000_000).fill(0));
    expect(() => budget.consume(new Array(1_000_000).fill(0))).toThrow('安全加载限制');
  });

  it('主清单有独立字节限制，解析前检查嵌套结构并正确处理字符串转义', () => {
    expect(() => validateCloudBudget(manifest(), manifestSha, new Map([[manifestSha, CLOUD_MAX_MANIFEST_BYTES + 1], [sha, 1]]))).toThrow('安全加载限制');
    expect(() => parseCloudJson('['.repeat(65) + '0' + ']'.repeat(65))).toThrow('安全加载限制');
    const literal = { text: '[{'.repeat(100) + '\\"[,]', raw: '正常谱面' };
    expect(parseCloudJson(JSON.stringify(literal))).toEqual(literal);
    expect(() => parseCloudJson('{')).toThrow();
  });
});
