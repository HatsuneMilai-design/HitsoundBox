import { describe, expect, it } from 'vitest';
import { buildLibraryQuery, normalizeLibraryQuery, parseLibraryUrl } from '@/lib/libraryUrl';

describe('首页浏览状态的 URL', () => {
  it('解析库 / 用户 / 目录 / 搜索词 / 目录筛选', () => {
    expect(parseLibraryUrl('?library=12&category=bell%2Fsoft&q=drum&filter=kick')).toMatchObject({
      library: 12, user: null, category: 'bell/soft', q: 'drum', filter: 'kick',
      filters: { format: '', minSizeKb: '', maxSizeKb: '', minDur: '', maxDur: '', tag: '', sort: '', minRating: '', libSort: '' },
    });
    expect(parseLibraryUrl('user=7&category=&q=%20%20')).toMatchObject({
      library: null, user: 7, category: '', q: '', filter: '',
      filters: { format: '', minSizeKb: '', maxSizeKb: '', minDur: '', maxDur: '', tag: '', sort: '', minRating: '', libSort: '' },
    });
  });

  it('库与用户同时出现时以库为准；非法 id / 控制字符不保留', () => {
    expect(parseLibraryUrl('library=3&user=7').user).toBeNull();
    expect(parseLibraryUrl('library=0&user=7').library).toBeNull();
    expect(parseLibraryUrl('library=abc&user=7')).toMatchObject({ library: null, user: 7 });
    expect(parseLibraryUrl('q=%00bad&filter=%1F')).toMatchObject({ q: '', filter: '' });
  });

  it('生成规范 query：空目录保留、默认字段省略、库优先于用户', () => {
    expect(buildLibraryQuery({ library: 3, user: 7, category: '', q: ' bell ', filter: ' a ' }))
      .toBe('library=3&category=&q=bell&filter=a');
    expect(buildLibraryQuery({ library: null, user: 7, category: null })).toBe('user=7');
    expect(buildLibraryQuery({})).toBe('');
  });

  it('搜索筛选往返：合法值保留、非法值丢弃', () => {
    const query = buildLibraryQuery({
      q: 'bell',
      filters: {
        format: 'wav', minSizeKb: '10', maxSizeKb: '200', minDur: '0.1', maxDur: '0.5',
        tag: ' drums ', sort: 'duration', minRating: '4', libSort: 'newest',
      },
    });
    expect(query).toBe('q=bell&format=wav&minKb=10&maxKb=200&minDur=0.1&maxDur=0.5&tag=drums&sort=duration&minRating=4&libSort=newest');
    expect(parseLibraryUrl(query).filters).toEqual({
      format: 'wav', minSizeKb: '10', maxSizeKb: '200', minDur: '0.1', maxDur: '0.5',
      tag: 'drums', sort: 'duration', minRating: '4', libSort: 'newest',
    });
    expect(parseLibraryUrl('format=flac&minKb=-1&minDur=abc&sort=nope&minRating=5&libSort=x').filters).toEqual({
      format: '', minSizeKb: '', maxSizeKb: '', minDur: '', maxDur: '', tag: '', sort: '', minRating: '', libSort: '',
    });
  });

  it('normalize 只保留白名单字段，登录回跳不会带上外站参数', () => {
    expect(normalizeLibraryQuery('?library=3&category=bell&q=x&next=https%3A%2F%2Fevil.test&login_error=no'))
      .toBe('library=3&category=bell&q=x');
    expect(normalizeLibraryQuery('?next=https://evil.test')).toBe('');
  });
});
