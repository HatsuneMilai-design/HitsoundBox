import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LibraryCard } from '@/components/LibraryCard';
import type { CommunityLibrary } from '@/types';

vi.mock('@/store', () => ({ useStore: () => vi.fn() }));
vi.mock('@/lib/useDeviceAdaptation', () => ({ useDeviceAdaptation: () => false }));
vi.mock('@/lib/api', () => ({ libraryZipUrl: () => '/download' }));
vi.mock('@/components/social/widgets', () => ({ FavoriteButton: () => null }));

describe('LibraryCard 来源与审核徽章', () => {
  it.each([
    ['original', 'pending', false, '原创·待审核', 'amber'],
    ['original', 'rejected', true, '已驳回', 'red'],
    ['original', 'rejected', false, null, null],
    ['original', 'verified', false, '原创', 'emerald'],
    ['reupload', 'pending', false, '转载·待审核', 'amber'],
    ['reupload', 'rejected', true, '已驳回', 'red'],
    ['reupload', 'rejected', false, null, null],
    ['reupload', 'approved', false, '转载·已通过', 'sky'],
  ] as const)('%s %s ownerView=%s', (source_type, verification_status, ownerView, label, color) => {
    const lib: CommunityLibrary = {
      id: 42, owner_id: 1, library_name: 'Kit', cover_image: '', visibility: 'public',
      tags: '', created_at: '2026-01-01', source_type, verification_status,
    };
    const html = renderToStaticMarkup(createElement(LibraryCard, { lib, ownerView }));
    if (label === null) {
      expect(html).not.toMatch(/原创|转载|已驳回/);
    } else {
      expect(html).toMatch(new RegExp(`<span class="[^"]*bg-${color}-500/15[^"]*">${label}</span>`));
    }
  });
});
