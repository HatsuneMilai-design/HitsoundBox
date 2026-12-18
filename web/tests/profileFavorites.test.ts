import { describe, expect, it } from 'vitest';
import { favoriteBeatmapCard, favoriteSoundEntry, removeFavorite, type FavoriteBeatmap, type FavoriteFile } from '@/lib/profileFavorites';
import { communityFileDownloadUrl, entryDownloadUrl, entryUrl } from '@/lib/api';

const file: FavoriteFile = { id: 1, user_id: 7, target_type: 'file', target_id: '3:Clap/a #&.wav', created_at: '', libraryId: 3, libraryName: '库', path: 'Clap/a #&.wav', filename: 'a #&.wav', is_system: false, available: true, size: 12, format: 'wav', duration: 1, category: 'Clap' };
const beatmap: FavoriteBeatmap = { id: 1, user_id: 7, target_type: 'beatmap', target_id: '39804', created_at: '', beatmapset_id: 39804, beatmap_id: 131052, title: 'Move That Body', artist: 'Sota Fujimori', mapper: 'Mapper', difficulty: 'Extreme', background: 'cover', preview_url: 'preview', bpm: 196, stars: 6.17, osu_url: 'https://osu.ppy.sh/beatmapsets/39804' };

describe('收藏素材映射', () => {
  it('社区音效直接复用音源及计数下载端点，特殊字符正确编码', () => {
    const sound = favoriteSoundEntry(file)!;
    expect(sound).toMatchObject({ name: file.filename, baseUrl: '/community/3', category: 'Clap', size: 12 });
    expect(entryUrl(sound)).toBe('/community/3/Clap/a%20%23%26.wav');
    expect(communityFileDownloadUrl(file.libraryId!, sound.path)).toBe('/api/libraries/3/file/download?path=Clap%2Fa%20%23%26.wav');
  });
  it('官方 stable 收藏定位静态音源，目录仍是首页真实分类', () => {
    const sound = favoriteSoundEntry({ ...file, is_system: true, target_id: '2:__stable__/drum/hitclap.wav', path: '__stable__/drum/hitclap.wav', filename: 'hitclap.wav' })!;
    expect(sound.category).toBe('osu!stable官方音效/Stable/Drum');
    expect(entryUrl(sound)).toBe('/samples/official/v2/drum/hitclap.wav');
    expect(entryDownloadUrl(sound)).toBe('/samples/official/v2/drum/hitclap.wav');
  });
  it('官方附加音效保留独立音源路由', () => {
    const sound = favoriteSoundEntry({ ...file, is_system: true, path: '__extra__/fx/a.wav' })!;
    expect(entryUrl(sound)).toBe('/sounds-extra/fx/a.wav');
    expect(entryDownloadUrl(sound)).toBe('/sounds-extra/fx/a.wav');
  });
  it('个人库收藏保留内容指纹与站内引用来源，同时继续使用本库权限下载', () => {
    const source = { libraryId: 8, libraryName: '来源库', ownerId: 9, ownerName: '库主', path: 'original.wav' };
    const sound = favoriteSoundEntry({ ...file, sha256: 'a'.repeat(64), source })!;
    expect(sound.sha256).toBe('a'.repeat(64)); expect(sound.source).toEqual(source);
    expect(entryUrl(sound)).toBe('/community/3/Clap/a%20%23%26.wav');
  });
  it('失效文件不生成可试听或下载素材', () => {
    expect(favoriteSoundEntry({ ...file, available: false })).toBeNull();
    expect(favoriteSoundEntry({ ...file, libraryId: null })).toBeNull();
  });
  it('站内内置鼓组与乐器收藏映射为 /samples/drums 与 /samples/instruments 音源', () => {
    const drum = favoriteSoundEntry({
      ...file,
      libraryId: null,
      is_system: true,
      target_id: 'drums:black-pearl/36-Pearl-22-Kick-1.wav',
      path: 'black-pearl/36-Pearl-22-Kick-1.wav',
      filename: 'Pearl-22-底鼓 力度1.wav',
      category: '__drums__/真实鼓组/黑珍珠/底鼓',
    })!;
    expect(drum.baseUrl).toBe('/samples/drums');
    expect(entryUrl(drum)).toBe('/samples/drums/black-pearl/36-Pearl-22-Kick-1.wav');

    const inst = favoriteSoundEntry({
      ...file,
      libraryId: null,
      is_system: true,
      target_id: 'instruments:upright-kw/A0vH.wav',
      path: 'upright-kw/A0vH.wav',
      filename: '钢琴强奏 A0.wav',
      category: '__drums__/KW 立式钢琴/强奏',
    })!;
    expect(inst.baseUrl).toBe('/samples/instruments');
    expect(entryUrl(inst)).toBe('/samples/instruments/upright-kw/A0vH.wav');
    expect(favoriteSoundEntry({ ...file, libraryId: null, available: false, target_id: 'drums:black-pearl/36-Pearl-22-Kick-1.wav' })).toBeNull();
  });
  it('收藏卡保留当时难度与谱面元数据，并隔离推荐卡预览归属', () => {
    expect(favoriteBeatmapCard(beatmap)).toMatchObject({ id: -1, beatmapset_id: 39804, beatmap_id: 131052, difficulty: 'Extreme', preview_url: 'preview', comment: null });
  });
  it('取消收藏只移除目标组，不动其他收藏或原素材', () => {
    const groups = { file: [file], beatmap: [beatmap] };
    const next = removeFavorite(groups, 'file', file.target_id);
    expect(next.file).toEqual([]);
    expect(next.beatmap).toBe(groups.beatmap);
    expect(groups.file).toEqual([file]);
  });
});
