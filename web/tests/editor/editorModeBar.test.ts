import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { EditorModeBar } from '@/editor/ui/EditorModeBar';

function renderModeBar(overrides: Partial<Parameters<typeof EditorModeBar>[0]> = {}) {
  return renderToStaticMarkup(
    createElement(EditorModeBar, {
      mode: 'sound',
      onMode: () => {},
      hasContent: true,
      title: 'Dear Friend',
      artist: 'nanahira',
      creator: 'RyuK',
      difficulty: 'Dear Friend',
      onDifficulty: () => {},
      difficultyRef: null,
      difficultyOpen: false,
      difficultyHotkey: 'Tab',
      save: { text: '已保存', detail: '已保存', tone: 'saved' },
      saving: false,
      onSave: () => {},
      ...overrides,
    }),
  );
}

describe('EditorModeBar mapper attribution', () => {
  it('renders artist and clickable mapper link with safe external attributes', () => {
    const html = renderModeBar({ artist: 'nanahira', creator: '  RyuK  ' });
    expect(html).toContain('class="editor-track-meta"');
    expect(html).toContain('class="editor-track-artist">nanahira</span>');
    expect(html).toContain('class="editor-track-sep" aria-hidden="true">·</span>');
    expect(html).toContain('class="editor-track-creator-label">谱师</span>');
    expect(html).toContain('href="https://osu.ppy.sh/users/RyuK"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('data-testid="editor-track-creator"');
    expect(html).toContain('title="在 osu! 打开 RyuK 的主页"');
    expect(html).toContain('title="nanahira - Dear Friend (RyuK)"');
    expect(html).toContain('>RyuK</a>');
  });

  it('URL-encodes spaces and special characters in mapper name', () => {
    const html = renderModeBar({ creator: 'RyuK & Friends' });
    expect(html).toContain('href="https://osu.ppy.sh/users/RyuK%20%26%20Friends"');
    expect(html).toContain('>RyuK &amp; Friends</a>');
  });

  it('disambiguates all-numeric mapper usernames from osu! user IDs', () => {
    const html = renderModeBar({ creator: '12345' });
    expect(html).toContain('href="https://osu.ppy.sh/users/12345?key=username"');
    expect(html).toContain('>12345</a>');
  });

  it('renders malformed surrogate creator names without crashing or linking', () => {
    const malformed = `${'A'.repeat(119)}\uD83D`;
    const html = renderModeBar({ creator: malformed });
    expect(html).toContain('class="editor-track-creator-label">谱师</span>');
    expect(html).not.toContain('<a ');
    expect(html).not.toContain('href=');
  });

  it('handles missing or non-string metadata safely', () => {
    const numericCreatorHtml = renderModeBar({
      artist: undefined as unknown as string,
      creator: 12345 as unknown as string,
    });
    expect(numericCreatorHtml).not.toContain('editor-track-artist');
    expect(numericCreatorHtml).not.toContain('editor-track-sep');
    expect(numericCreatorHtml).toContain('href="https://osu.ppy.sh/users/12345?key=username"');
    expect(numericCreatorHtml).toContain('>12345</a>');

    const objectCreatorHtml = renderModeBar({
      title: undefined as unknown as string,
      artist: null as unknown as string,
      creator: {} as unknown as string,
    });
    expect(objectCreatorHtml).not.toContain('editor-track-artist');
    expect(objectCreatorHtml).not.toContain('editor-track-creator-label');
    expect(objectCreatorHtml).not.toContain('data-testid="editor-track-creator"');
  });

  it('omits separator, label, and link when creator is empty or whitespace-only', () => {
    for (const creator of [undefined, '', '   ']) {
      const html = renderModeBar({ artist: 'nanahira', creator });
      expect(html).toContain('class="editor-track-artist">nanahira</span>');
      expect(html).not.toContain('editor-track-sep');
      expect(html).not.toContain('editor-track-creator-label');
      expect(html).not.toContain('data-testid="editor-track-creator"');
      expect(html).toContain('title="nanahira - Dear Friend"');
    }
  });

  it('renders mapper link without leading separator when artist is empty', () => {
    const html = renderModeBar({ artist: '   ', creator: 'RyuK' });
    expect(html).not.toContain('editor-track-artist');
    expect(html).not.toContain('editor-track-sep');
    expect(html).toContain('class="editor-track-creator-label">谱师</span>');
    expect(html).toContain('href="https://osu.ppy.sh/users/RyuK"');
  });
});

describe('EditorModeBar difficulty stats (2x2)', () => {
  it('renders CS, AR, OD, HP in order with semantic colors and trimmed decimals', () => {
    const html = renderModeBar({
      difficultyStats: { cs: 4, ar: 9.5, od: 8.25, hp: Number.NaN },
      onOpenSongSetup: () => {},
    });
    expect(html).toContain('<button type="button" class="editor-difficulty-stats is-clickable" data-testid="editor-difficulty-stats" aria-label="CS 4（圆圈大小） · AR 9.5（缩圈速度） · OD 8.25（判定严格度） · HP —（掉血速率） · 点击打开谱面设置"');
    const csIdx = html.indexOf('is-cs');
    const arIdx = html.indexOf('is-ar');
    const odIdx = html.indexOf('is-od');
    const hpIdx = html.indexOf('is-hp');
    expect(csIdx).toBeGreaterThan(-1);
    expect(arIdx).toBeGreaterThan(csIdx);
    expect(odIdx).toBeGreaterThan(arIdx);
    expect(hpIdx).toBeGreaterThan(odIdx);
    expect(html).toContain('>CS</span><span class="editor-difficulty-stat-value">4</span>');
    expect(html).toContain('>AR</span><span class="editor-difficulty-stat-value">9.5</span>');
    expect(html).toContain('>OD</span><span class="editor-difficulty-stat-value">8.25</span>');
    expect(html).toContain('>HP</span><span class="editor-difficulty-stat-value">—</span>');
    expect(html).toContain('点击打开谱面设置');
    expect(html.indexOf('data-testid="editor-difficulty-stats"')).toBeLessThan(
      html.indexOf('class="editor-track-identity"'),
    );
  });

  it('renders non-clickable div when disabled or handler omitted', () => {
    const disabledHtml = renderModeBar({
      difficultyStats: { cs: 4, ar: 9, od: 8, hp: 6 },
      onOpenSongSetup: () => {},
      songSetupDisabledReason: '正在观看他人直播，不能修改谱面设置',
    });
    expect(disabledHtml).toContain('<div class="editor-difficulty-stats" data-testid="editor-difficulty-stats"');
    expect(disabledHtml).toContain('正在观看他人直播，不能修改谱面设置');
    expect(disabledHtml).not.toContain('点击打开谱面设置');

    const readOnlyHtml = renderModeBar({
      difficultyStats: { cs: 4, ar: 9, od: 8, hp: 6 },
    });
    expect(readOnlyHtml).toContain('<div class="editor-difficulty-stats" data-testid="editor-difficulty-stats"');
    expect(readOnlyHtml).not.toContain('is-clickable');
  });

  it('hides stats when hasContent is false or difficultyStats is null', () => {
    expect(renderModeBar({ hasContent: false, difficultyStats: { cs: 4, ar: 9, od: 8, hp: 6 } })).not.toContain(
      'data-testid="editor-difficulty-stats"',
    );
    expect(renderModeBar({ difficultyStats: null })).not.toContain('data-testid="editor-difficulty-stats"');
  });

  it('adds has-star-pill class only when trigger stars are rendered', () => {
    expect(renderModeBar({ difficultyStars: 3.29 })).toContain('class="editor-current-difficulty has-star-pill"');
    expect(renderModeBar({ difficultyStars: null })).toContain('class="editor-current-difficulty"');
    expect(renderModeBar({ difficultyStars: null })).not.toContain('has-star-pill');
    expect(renderModeBar({ hasContent: false, difficultyStars: 3.29 })).not.toContain('has-star-pill');
  });
});
