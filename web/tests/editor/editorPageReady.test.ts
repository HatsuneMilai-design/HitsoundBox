// 编辑器什么时候算「内容好了」（跳转加载动画据此退场；2026-10-09 用户要求：要等谱面背景图加载好）。

import { describe, expect, it } from 'vitest';
import { editorPageReady } from '@/editor/editorPageReady';

describe('editorPageReady', () => {
  it('本机缓存还没恢复完 → 没好', () => {
    expect(editorPageReady({ cacheReady: false, bgUrl: null, bgLoadedUrl: null })).toBe(false);
  });

  it('恢复完、没有背景图 → 好了', () => {
    expect(editorPageReady({ cacheReady: true, bgUrl: null, bgLoadedUrl: null })).toBe(true);
  });

  it('有背景图：图片真正加载出来（load / error）之前没好', () => {
    expect(editorPageReady({ cacheReady: true, bgUrl: 'blob:a', bgLoadedUrl: null })).toBe(false);
    expect(editorPageReady({ cacheReady: true, bgUrl: 'blob:a', bgLoadedUrl: 'blob:a' })).toBe(true);
  });

  it('加载完的是上一张图（换了背景）→ 不算', () => {
    expect(editorPageReady({ cacheReady: true, bgUrl: 'blob:b', bgLoadedUrl: 'blob:a' })).toBe(false);
  });
});
