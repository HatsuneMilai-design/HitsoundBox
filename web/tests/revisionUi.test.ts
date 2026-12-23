vi.mock('@/components/ui/confirm-dialog', () => ({ confirmDialog: vi.fn(async () => true) }));
import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import VersionsDialog from '@/components/VersionsDialog';
import RevisionPreview from '@/components/RevisionPreview';
import { AdminReview } from '@/components/admin/AdminModeration';
import type { CommunityLibrary, LibraryVersion } from '@/types';

const h = vi.hoisted(() => ({
  state: [] as unknown[], index: 0, scan: null as { uploadId: string; totalFiles: number; totalSize: number } | null,
  release: vi.fn(), create: vi.fn(), restore: vi.fn(), cancel: vi.fn(), review: vi.fn(), versions: vi.fn(),
  queue: vi.fn(), success: vi.fn(), error: vi.fn(), fetchRevision: vi.fn(),
}));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: (initial: unknown) => {
    const index = h.index++;
    if (!(index in h.state)) h.state[index] = initial;
    return [h.state[index], (next: unknown) => { h.state[index] = next; }];
  },
  useRef: (current: unknown) => ({ current }),
  useEffect: () => {}, useCallback: (callback: unknown) => callback,
}));
vi.mock('@/lib/useScanLease', () => ({ useScanLease: () => ({
  scan: h.scan, release: h.release, adopt: vi.fn(),
  consume: (operation: (scan: NonNullable<typeof h.scan>) => Promise<unknown>) => operation(h.scan!),
}) }));
vi.mock('sonner', () => ({ toast: { success: h.success, error: h.error } }));
vi.mock('@/lib/api', () => ({
  fetchVersionsApi: h.versions, createVersionApi: h.create, restoreVersionApi: h.restore, cancelRevisionApi: h.cancel,
  fetchReviewQueueApi: h.queue, reviewActionApi: h.review, fetchRevisionApi: h.fetchRevision,
  revisionFileUrl: (id: number, revision: string, path: string, download: boolean) =>
    `/api/libraries/${id}/revisions/${revision}/file?path=${encodeURIComponent(path)}${download ? '&download=1' : ''}`,
}));
const lib = { id: 4, library_name: '样本库', version: '1.0' } as CommunityLibrary;
const history = (values: Partial<LibraryVersion>) => ({ id: 1, library_id: 4, version: '1.0', notes: '', file_changes: null,
  file_count: 1, created_at: '2026-10-10 12:00:00', ...values }) as LibraryVersion;
function flatten(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(flatten);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  return [element, ...flatten(element.props.children as ReactNode)];
}
function text(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  return node && typeof node === 'object' && 'props' in node ? text(node.props.children as ReactNode) : '';
}
const button = (root: ReactNode, label: string) => flatten(root).find(node => typeof node.props.onClick === 'function' && text(node).trim() === label)!;
const click = async (root: ReactNode, label: string) => { await (button(root, label).props.onClick as () => Promise<unknown>)(); };
function versions() { h.index = 0; return VersionsDialog({ lib, open: true, onOpenChange: vi.fn(), onChanged: vi.fn() }); }
beforeEach(() => {
  h.state = []; h.index = 0; h.scan = null; vi.clearAllMocks();
  h.versions.mockResolvedValue({ versions: [], current: '1.0' });
  h.queue.mockResolvedValue({ libraries: [] });
});
afterEach(() => vi.unstubAllGlobals());

describe('候审版本界面保持旧版公开，并绑定审核对象', () => {
  it('待审版提供预览和取消，不可恢复；带 revision_id 的已审核历史仍可恢复', () => {
    h.state = [[history({ id: 'pending', version: '2.0', review_status: 'pending', revision_id: 'uuid-pending' }),
      history({ id: 2, version: '0.9', review_status: 'approved', revision_id: 'uuid-approved' })], '1.0', false, false, '', '', null];
    const root = versions();
    expect(text(root)).toContain('旧版本继续公开');
    expect(button(root, '预览')).toBeDefined();
    expect(button(root, '取消待审')).toBeDefined();
    expect(flatten(root).filter(node => typeof node.props.onClick === 'function' && text(node) === '恢复')).toHaveLength(1);
  });

  it('新版本送审后的提示使用请求版本号，当前库版本保持旧版', async () => {
    h.scan = { uploadId: 'scan', totalFiles: 1, totalSize: 3 };
    h.state = [[], '1.0', false, false, '2.0', '新版', null];
    h.create.mockResolvedValue({ pending: true, revisionId: 'uuid', library: lib });
    await click(versions(), '发布新版本');
    expect(h.create).toHaveBeenCalledWith(4, { version: '2.0', notes: '新版', uploadId: 'scan' });
    expect(h.success).toHaveBeenCalledWith('v2.0 已提交审核，当前 v1.0 继续公开');
    expect(h.release).not.toHaveBeenCalled();
  });

  it('关闭版本窗口释放未提交扫描，取消待审请求绑定具体 UUID', async () => {
    h.state = [[history({ id: 'pending', version: '2.0', review_status: 'pending', revision_id: 'uuid-pending' })], '1.0', false, false, '', '', null];

    const root = versions();
    const dialog = flatten(root).find(node => node.props.open === true && typeof node.props.onOpenChange === 'function')!;
    (dialog.props.onOpenChange as (open: boolean) => void)(false);
    expect(h.release).toHaveBeenCalledOnce();
    await click(root, '取消待审');
    expect(h.cancel).toHaveBeenCalledWith(4, 'uuid-pending');
  });

  it('管理员看到待审与当前版本的区别，批准带上被查看的 UUID', async () => {
    const libraries = [{ ...lib, pending_revision_id: 'uuid-new', pending_version: '2.0', created_at: '2026-10-01 12:00:00', submitted_at: '2026-10-10 12:00:00' }];
    h.state = [null, '', false, null, { query: h.queue }, { libraries }, false, ''];
    h.index = 0;
    const root = AdminReview();
    expect(text(root)).toContain('待审 v2.0 · 当前公开 v1.0');
    expect(button(root, '预览')).toBeDefined();
    await click(root, '通过');
    expect(h.review).toHaveBeenCalledWith(4, 'approve', '', 'uuid-new');
  });

  it('预览只有显式试听才创建音频，下载与试听使用候审 UUID', async () => {
    const props = { libraryId: 4, libraryName: '样本库', revisionId: 'uuid-new', open: true, onOpenChange: vi.fn() };
    h.state = [{ key: '4:uuid-new', data: { version: '2.0', totalSize: 3, files: [{ path: '中文.wav', size: 3 }] } }, null, null];
    h.index = 0;
    const root = RevisionPreview(props);
    expect(flatten(root).filter(node => node.type === 'audio')).toHaveLength(0);
    expect(flatten(root).find(node => node.type === 'a')?.props.href).toBe('/api/libraries/4/revisions/uuid-new/file?path=%E4%B8%AD%E6%96%87.wav&download=1');
    await click(root, '试听'); h.index = 0;
    expect(flatten(RevisionPreview(props)).find(node => node.type === 'audio')?.props.src).toBe('/api/libraries/4/revisions/uuid-new/file?path=%E4%B8%AD%E6%96%87.wav');
  });

  it('首次提交预览使用 initial 专用下载路径，私密库不依赖公共详情接口', () => {
    h.state = [{ key: '4:initial', data: { version: '1.0', totalSize: 3, files: [{ path: 'a.wav', size: 3 }] } }, null, null];
    h.index = 0;
    const root = RevisionPreview({ libraryId: 4, libraryName: '私密待审库', open: true, onOpenChange: vi.fn() });
    expect(flatten(root).find(node => node.type === 'a')?.props.href).toBe('/api/libraries/4/revisions/initial/file?path=a.wav&download=1');
  });
});
