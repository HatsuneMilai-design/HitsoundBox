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
