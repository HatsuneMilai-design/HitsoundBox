import { describe, expect, it } from 'vitest';
import { libraryFileKey, libraryLivePrefix, listLibraryLiveEntries, registeredLibraryLiveEntries } from '../../cloud/src/libraryStorage';

describe('普通音效库的旧存储兼容', () => {
  it('不可变内容覆盖 live 与普通库 extra 解析，系统 extra 身份保持', () => {
    const active_prefix = 'community/7/revisions/12345678-1234-1234-1234-123456789abc/';
    const lib = { id: 7, sound_storage: 'sounds', active_prefix };
    expect(libraryLivePrefix(lib)).toBe(active_prefix);
    expect(libraryFileKey(lib, 'Kick/a.wav')).toBe(`${active_prefix}Kick/a.wav`);
    expect(libraryFileKey(lib, '__extra__/a.wav')).toBe(`${active_prefix}__extra__/a.wav`);
    expect(libraryFileKey({...lib,is_system:1},'__extra__/a.wav')).toBe('extra/a.wav');
  });
  it('未登记的候审和内部索引不会被旧根目录快照吞入', async () => {
    const keys = ['community/8/ok.wav', 'community/8/revisions/pending/new.wav', 'community/8/_index/audio.json'];
    const bucket = { list: async () => ({ objects: keys.map(key => ({ key })), truncated: false }) };
    expect(await listLibraryLiveEntries(bucket as unknown as Parameters<typeof listLibraryLiveEntries>[0], { id: 8 }))
      .toEqual([{ path: 'ok.wav', key: 'community/8/ok.wav' }]);
    expect(registeredLibraryLiveEntries({ id: 8 }, ['revisions/private/new.wav', '_index/audio.json']))
      .toEqual([]);
  });
  it('登记清单排除版本、危险路径，正常 __extra__ 路径仍在本库；封面仅取登记值', () => {
    expect(registeredLibraryLiveEntries({ id: 8, cover_image: 'cover.jpg' }, [
      'ok.wav', '__extra__/own.wav', 'versions/1.0/old.wav', '../7/secret.wav', '/absolute.wav',
      'a//b.wav', 'a\\b.wav', 'C:/secret.wav', 'null\0.wav', './x.wav', 'ok.wav',
    ])).toEqual([
      { path: 'ok.wav', key: 'community/8/ok.wav' },
      { path: '__extra__/own.wav', key: 'community/8/__extra__/own.wav' },
      { path: 'cover.jpg', key: 'community/8/cover.jpg' },
    ]);
  });
  it('Lasse 分类改为普通库后，音频仍从原 sounds/ 根读取', () => {
    const lib = { id: 7, is_system: 0, sound_storage: 'sounds' };
    expect(libraryLivePrefix(lib)).toBe('sounds/');
    expect(libraryFileKey(lib, 'Clap/clap #1.wav')).toBe('sounds/Clap/clap #1.wav');
    expect(libraryFileKey(lib, '__extra__/old.wav')).toBe('extra/old.wav');
  });

  it('只有明确的存储标记使用 sounds/，普通库与库中同名目录仍隔离', () => {
    for (const lib of [{ id: 8 }, { id: 8, sound_storage: '' }, { id: 8, sound_storage: 'Sounds' }]) {
      expect(libraryLivePrefix(lib)).toBe('community/8/');
      expect(libraryFileKey(lib, '__extra__/own.wav')).toBe('community/8/__extra__/own.wav');
    }
  });

  it('官方覆盖文件继续从 extra/ 读取，系统身份不改变普通 live 前缀', () => {
    const lib = { id: 9, is_system: 1 };
    expect(libraryLivePrefix(lib)).toBe('community/9/');
    expect(libraryFileKey(lib, '__extra__/overlay.wav')).toBe('extra/overlay.wav');
  });

  it('旧 sounds/ 库打包和快照同时收集音频、独立封面及已登记覆盖文件，不混入其他库和历史版本', async () => {
    const keys = [
      'sounds/Kick/a.wav',
      'sounds/unindexed.wav',
      'sounds/versions/not-live.wav',
      'community/7/cover.png',
      'community/7/versions/1.0/old.wav',
      'community/8/cover.jpg',
      'extra/registered.wav',
      'extra/unrelated.wav',
    ];
    const bucket = { list: async ({ prefix }: { prefix: string }) => ({
      objects: keys.filter((key) => key.startsWith(prefix)).map((key) => ({ key })), truncated: false,
    }) };
    const entries = await listLibraryLiveEntries(bucket as unknown as Parameters<typeof listLibraryLiveEntries>[0], { id: 7, sound_storage: 'sounds' }, ['Kick/a.wav', '__extra__/registered.wav']);
    expect(entries).toEqual([
      { path: 'Kick/a.wav', key: 'sounds/Kick/a.wav' },
      { path: '__extra__/registered.wav', key: 'extra/registered.wav' },
      { path: 'cover.png', key: 'community/7/cover.png' },
    ]);
  });

  it('普通库打包与快照排除历史版本，但保留自己的 __extra__ 目录', async () => {
    const keys = ['community/8/__extra__/own.wav', 'community/8/cover.png', 'community/8/versions/1.0/old.wav'];
    const bucket = { list: async ({ prefix }: { prefix: string }) => ({
      objects: keys.filter((key) => key.startsWith(prefix)).map((key) => ({ key })), truncated: false,
    }) };
    expect(await listLibraryLiveEntries(bucket as unknown as Parameters<typeof listLibraryLiveEntries>[0], { id: 8 })).toEqual([
      { path: '__extra__/own.wav', key: 'community/8/__extra__/own.wav' },
      { path: 'cover.png', key: 'community/8/cover.png' },
    ]);
  });
});
