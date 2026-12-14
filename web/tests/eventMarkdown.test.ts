import { expect, it } from 'vitest';
import { parseEventMarkdown, parseVideoEmbedUrl, extractFirstEventImage, extractEventExcerpt, sanitizeEventImageUrl } from '../src/lib/eventMarkdown';

it('keeps markup as text and restricts image and video destinations', () => {
  expect(parseEventMarkdown('<b>text</b>')).toEqual([{ type: 'paragraph', children: [{ type: 'text', text: '<b>text</b>' }] }]);
  expect(sanitizeEventImageUrl('data:text/plain,example')).toBeNull();
  expect(parseVideoEmbedUrl('https://example.org/watch?v=abcdefghijk')).toBeNull();
  expect(parseVideoEmbedUrl('https://youtu.be/abcdefghijk')?.embedUrl).toMatch(/^https:\/\/www\.youtube-nocookie\.com\//);
  expect(parseVideoEmbedUrl('BV1xx411c7mD')?.embedUrl).toMatch(/^https:\/\/player\.bilibili\.com\//);
  expect(extractFirstEventImage('![](http://example.org/a) ![](/api/events/media/00000000-0000-0000-0000-000000000001.png)')).toBe('/api/events/media/00000000-0000-0000-0000-000000000001.png');
  expect(extractEventExcerpt('# Hello **world**')).toBe('Hello world');
});

it('requires an explicit HTTPS URL for an external Markdown image', () => {
  expect(sanitizeEventImageUrl('https:images.example.org/a.png')).toBeNull();
});

import { describe, expect, it } from 'vitest';
import { formatOsuTimestamp, parseInlineMarkdown, parseOsuTimestampMs } from '../src/lib/eventMarkdown';

describe('osu! timestamp parsing in eventMarkdown', () => {
  it('parses and formats osu! timestamps in inline text', () => {
    expect(formatOsuTimestamp(32100)).toBe('00:32:100');
    expect(parseOsuTimestampMs('01:05:400 (1,2,3) -')).toBe(65400);
    const nodes = parseInlineMarkdown('请检查 00:32:100 和 01:05:400 (1,2,3) - 这两处');
    const stamps = nodes.filter((n) => n.type === 'timestamp');
    expect(stamps).toHaveLength(2);
    expect(stamps[0]).toMatchObject({ type: 'timestamp', timeMs: 32100 });
    expect(stamps[1]).toMatchObject({ type: 'timestamp', timeMs: 65400 });
  });
});

it('accepts only registered image paths and official image hosts, and keeps relative links local', async () => {
  const { sanitizeEventLinkUrl, sanitizeEventImageUrl } = await import('../src/lib/eventMarkdown');
  for (const url of ['/api/events/media/a.png', 'https://example.org/a', 'https://user@a.ppy.sh/a']) {
    expect(sanitizeEventImageUrl(url)).toBeNull();
  }
  for (const url of ['https://a.ppy.sh/a', 'https://assets.ppy.sh/a']) expect(sanitizeEventImageUrl(url)).toBe(url);
  expect(sanitizeEventLinkUrl('/\\example.org')).toBeNull();
  expect(sanitizeEventLinkUrl('/events/test')).toBe('/events/test');
});
