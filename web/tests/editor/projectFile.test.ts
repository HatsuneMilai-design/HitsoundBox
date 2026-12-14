// Phase 8：工程文件（projectFile）序列化/反序列化。
import { describe, expect, it } from 'vitest';
import { parseOsu } from '@/editor/import/osuParser';
import {
  createProjectFile,
  parseProjectFile,
  PROJECT_FILE_VERSION,
  projectNameOf,
  serializeProjectFile,
} from '@/editor/persistence/projectFile';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const fixtureText = readFileSync(join(__dirname, 'fixtures', 'sample-beatmap-osu.osu'), 'utf8');

function makeProject() {
  const r = parseOsu(fixtureText);
  return createProjectFile({
    beatmap: r.data,
    formatVersion: r.formatVersion,
    sampleMap: { '/sounds|dir/kick.wav': 'kick.wav' },
    now: 1700000000000,
  });
}

describe('projectFile 序列化往返', () => {
  it('serialize → parse 深度相等（含 beatmap/raw/sampleMap/时间戳）', () => {
    const p = makeProject();
    const text = serializeProjectFile(p);
    const back = parseProjectFile(text);
    expect(back).toEqual(p);
  });

  it('version 字段为当前版本', () => {
    expect(makeProject().version).toBe(PROJECT_FILE_VERSION);
    expect(JSON.parse(serializeProjectFile(makeProject())).version).toBe(PROJECT_FILE_VERSION);
  });

  it('createProjectFile：name 来自 metadata；createdAt=updatedAt=now', () => {
    const p = makeProject();
    expect(p.name).toBe(projectNameOf(p.beatmap.metadata));
    expect(p.createdAt).toBe(1700000000000);
    expect(p.updatedAt).toBe(1700000000000);
  });

  it('audioRef 占位可空可填', () => {
    const p = makeProject();
    expect(p.audioRef).toBeNull();
    p.audioRef = { filename: 'a.mp3' };
    expect(parseProjectFile(serializeProjectFile(p)).audioRef).toEqual({ filename: 'a.mp3' });
  });

  it('embeddedSamples（Phase 9 内嵌样本清单）默认空数组并随往返保留', () => {
    const p = makeProject();
    expect(p.embeddedSamples).toEqual([]);
    p.embeddedSamples = ['kick.wav', 'tom.wav'];
    expect(parseProjectFile(serializeProjectFile(p)).embeddedSamples).toEqual(['kick.wav', 'tom.wav']);
  });
});

describe('parseProjectFile 校验', () => {
  it('非 JSON / 缺字段 / 版本不符 → 抛错', () => {
    expect(() => parseProjectFile('not json')).toThrow();
    expect(() => parseProjectFile('{}')).toThrow();
    expect(() => parseProjectFile(JSON.stringify({ version: 999 }))).toThrow();
    expect(() => parseProjectFile(JSON.stringify({ version: 1 }))).toThrow();
  });

  it('beatmap.raw 缺失时容忍（旧工程），补默认 raw', () => {
    const p = makeProject() as unknown as Record<string, unknown>;
    const bm = p.beatmap as Record<string, unknown>;
    delete bm.raw;
    const back = parseProjectFile(JSON.stringify(p));
    expect(back.beatmap.raw).toBeTruthy();
  });

  it('embeddedSamples 缺失时容忍（Phase 8 旧工程），补空数组', () => {
    const p = makeProject() as unknown as Record<string, unknown>;
    delete p.embeddedSamples;
    const back = parseProjectFile(JSON.stringify(p));
    expect(back.embeddedSamples).toEqual([]);
  });

  it('旧工程（customSamples 音效槽、无 sampleFiles）→ sampleFiles 补空表，旧字段丢弃（2026-10-08）', () => {
    const p = makeProject() as unknown as Record<string, unknown>;
    const bm = p.beatmap as Record<string, unknown>;
    delete bm.sampleFiles;
    bm.customSamples = [{ kind: 'library', entryKey: '|old.wav' }];
    const back = parseProjectFile(JSON.stringify(p));
    expect(back.beatmap.sampleFiles).toEqual({});
    expect('customSamples' in back.beatmap).toBe(false);
  });
});

describe('谱面集难度清单（2026-10-08 切换难度）', () => {
  it('createProjectFile 默认 difficultySet = null；填入后随往返保留', () => {
    expect(makeProject().difficultySet).toBeNull();
    const r = parseOsu(fixtureText);
    const set = { currentId: 'd1', entries: [{ id: 'd1', version: 'Hard', mode: 0, objectCount: 3, filename: 'a.osu' }] };
    const p = createProjectFile({ beatmap: r.data, formatVersion: r.formatVersion, sampleMap: {}, difficultySet: set, now: 1 });
    expect(parseProjectFile(serializeProjectFile(p)).difficultySet).toEqual(set);
  });

  it('旧工程缺 difficultySet → 补 null（单难度）', () => {
    const p = JSON.parse(serializeProjectFile(makeProject()));
    delete p.difficultySet;
    expect(parseProjectFile(JSON.stringify(p)).difficultySet).toBeNull();
  });
});

describe('projectNameOf', () => {
  it('{artist} - {title} [{version}]，空字段回退', () => {
    const p = makeProject();
    const m = { ...p.beatmap.metadata, artist: 'A', title: 'T', version: 'V' };
    expect(projectNameOf(m)).toBe('A - T [V]');
    expect(projectNameOf({ ...m, artist: '', title: '', version: '' })).toBe('未命名文件');
  });
});
