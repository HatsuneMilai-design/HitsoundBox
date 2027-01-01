import { isValidElement, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EditorQueueCard } from '../src/editor/EditorQueueCard';
import { EditorQueuePanel } from '../src/editor/EditorQueuePanel';
import { readEditorQueueContext, writeEditorQueueContext } from '../src/lib/editorQueueContext';
import EventFeedSection from '../src/components/events/EventFeedSection';

const h = vi.hoisted(() => ({
  state: [] as unknown[], cursor: 0, user: { id: 1, role: 'user' },
  refresh: async () => {}, remove:vi.fn(), timeline:vi.fn().mockResolvedValue([]), list: vi.fn(), detail: vi.fn(), saveNote: vi.fn(),
  effects: [] as Array<() => void>,
}));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useEffect: (fn: () => void) => h.effects.push(fn),
  useCallback: (fn: unknown) => fn,
  useMemo: (fn: () => unknown) => fn(),
  useRef: (value: unknown) => {
    const index = h.cursor++;
    return h.state[index] ??= { current: value };
  },
  useState: (initial: unknown) => {
    const index = h.cursor++;
    if (!(index in h.state)) h.state[index] = typeof initial === 'function' ? initial() : initial;
    return [h.state[index], (next: unknown) => {
      h.state[index] = typeof next === 'function' ? next(h.state[index]) : next;
    }];
  },
}));
vi.mock('@/store', () => ({ useStore: (selector: (state: unknown) => unknown) => selector({user: h.user}) }));
vi.mock('@/lib/siteEvents', () => ({ useActivePageRefresh: ({onRefresh}: {onRefresh: () => Promise<void>}) => { h.refresh = onRefresh; } }));
vi.mock('@/lib/eventPostsApi', async original => ({
  ...await original<typeof import('../src/lib/eventPostsApi')>(), fetchEventTimeline:h.timeline, deleteEventPostApi:h.remove, fetchEventPostsApi: h.list, reviewEventSubmissionApi: h.saveNote,
}));
vi.mock('@/components/events/EventBeatmapReviewModule', () => ({ default: () => null }));
// Exercise the real error parser, including responses with a server-provided message.
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const result = await h.detail(decodeURIComponent(url.slice('/api/events/posts/'.length)), init?.signal);
    if (result instanceof Response) return result;
    return result === null ? new Response(null, { status: 404 }) : Response.json(result);
  }));
});
afterEach(() => { h.state = []; h.effects = []; vi.clearAllMocks(); vi.unstubAllGlobals(); });

function elements(node: ReactNode): Array<{ type: unknown; children: ReactNode; label?: string; click?: () => void }> {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<{ children?: ReactNode; title?: string; nextLabel?: string; onLoadMore?: () => void; onClick?: () => void }>(node)) return [];
  if (node.type === EditorQueueCard) {
    return [
      { type: node.type, label: node.props.title, children: node.props.nextLabel ?? node.props.children, click: node.props.onLoadMore ?? node.props.onClick },
      ...elements((node.type as (props: unknown) => ReactNode)(node.props)),
    ];
  }
  return [{ type: node.type, label: node.props.title, children: node.props.nextLabel ?? node.props.children, click: node.props.onLoadMore ?? node.props.onClick }, ...elements(node.props.children)];
}
function render() {
  h.cursor = 0;
  return elements(EventFeedSection({postId:null, onSelectPost:vi.fn()}));
}

it('uses server admin rights only for the same user and appends overlapping feed pages once', async () => {
  const post = (id: number) => ({
    id: String(id), title:'post '+id, author:{osuId:2,username:'mapper',avatar:''},
    publishedAt:1e20, category:'news', featureType:'none', pinned:false,
  });
  h.user = {id:1,role:'user'};
  h.list.mockResolvedValueOnce({posts:[post(1),post(2)],total:3,viewer:{isAdmin:true}})
    .mockResolvedValueOnce({posts:[post(2),post(3)],total:3,viewer:{isAdmin:true}});
  render();
  await h.refresh();
  const first = render();
  expect(first.some(e=>e.type === 'button' && Array.isArray(e.children) && e.children.includes('发布文章'))).toBe(true);
  first.find(e=>e.children === '加载更多')!.click!();
  await vi.waitFor(() => expect(render().filter(e=>e.type === 'article')).toHaveLength(3));
  expect(h.list.mock.calls[1][0]).toMatchObject({limit:50,offset:2});
  expect(render().some(e=>e.children === '加载更多')).toBe(false);
  h.user = {id:2,role:'user'};
  expect(render().some(e=>e.type === 'button' && Array.isArray(e.children) && e.children.includes('发布文章'))).toBe(false);
});

it.each(['cancelled','failed','loaded'] as const)('keeps the prior queue binding until import resolves (%s)', async outcome => {
  const data = new Map<string,string>();
  vi.stubGlobal('localStorage',{getItem:(key:string)=>data.get(key)??null,
    setItem:(key:string,value:string)=>data.set(key,value),removeItem:(key:string)=>data.delete(key)});
  const target = { kind:'event_review',postId:'post' } as const;
  const previous = {target, submissionId:'old',beatmap:{beatmapId:1}};
  writeEditorQueueContext(previous, 1);
  h.user = { id: 1, osu_id: 1, role: 'user' } as typeof h.user;
  const oldSub = { id:'old',sourceType:'link',beatmapId:1,osuUrl:'https://osu.ppy.sh/beatmapsets/1',
    title:'old',status:'pending',canReview:true,submitter:{osuId:2,username:'mapper',avatar:''},
    reviewNote:'',reviewer:null,reviewNotes:[] };
  const sub = { id:'next',sourceType:'link',beatmapId:2,osuUrl:'https://osu.ppy.sh/beatmapsets/1',
    title:'next',status:'pending',canReview:true,submitter:{osuId:2,username:'mapper',avatar:''},
    reviewNote:'someone else',reviewer:{osuId:999,username:'other',avatar:''},reviewNotes:[] };
  h.detail.mockResolvedValue({post:{title:'post'},review:{config:{title:'review'},
    viewer:{isAdmin:false},counts:{},submissions:[sub, oldSub]}});
  h.saveNote.mockResolvedValue(sub);
  let resolve!: (r: typeof outcome) => void;
  const result = new Promise<typeof outcome>(next=>{resolve=next;});
  const load = vi.fn(() => result);
  const panel = () => {
    h.cursor = 0; h.effects = [];
    return elements(EditorQueuePanel({visible:false,reviewPanelOpen:true,mountRequest:null,
      currentBeatmap:previous.beatmap,onLoadOsz:vi.fn(),onLoadLink:load}));
  };
  panel();
  for (const effect of h.effects) effect();
  await new Promise(next => setTimeout(next,0));
  const tree = panel();
  for (const effect of h.effects) effect();
  const before = readEditorQueueContext(1);
  expect(before?.submissionId).toBe('old');
  tree.find(el=>el.label === '在编辑器打开')!.click!();
  expect(load).toHaveBeenCalledWith('https://osu.ppy.sh/beatmapsets/1#osu/2', expect.any(Function));
  expect(readEditorQueueContext(1)).toEqual(before);
  resolve(outcome);
  await result;
  expect(readEditorQueueContext(1)?.submissionId).toBe(outcome === 'loaded' ? 'next' : 'old');
  tree.find(el=>el.label === '审核意见')!.click!();
  panel().find(el=>el.children === '保存意见')!.click!();
  expect(h.saveNote).toHaveBeenCalledWith('post','next',{reviewNote:''});
});

it('discards an inactive post when an event arrives while another detail is viewed', async () => {
  const open = (id: string) => { h.cursor = 0; h.effects = []; EventFeedSection({postId:id, onSelectPost:vi.fn()}); };
  h.detail.mockResolvedValueOnce({post:{canEdit:false}}).mockResolvedValue(null);
  vi.stubGlobal('window', {setTimeout, clearTimeout});
  open('A');
  await h.refresh(); // warmer response for A
  open('B');
  await h.refresh(); // invalidation while B is current
  open('A');
  h.effects.forEach(effect => effect());
  await vi.waitFor(() => expect(h.detail.mock.calls.map(c => c[0])).toEqual(['A', 'B', 'A']));
});

it('keeps the submission module mounted on silent failure only for the same post', async () => {
  const view = (postId: string) => {
    h.cursor = 0;
    h.effects = [];
    return elements(EventFeedSection({ postId, onSelectPost: vi.fn() }));
  };
  const title = 'Submission event';
  h.detail.mockReset().mockResolvedValueOnce({
    post: { id: 'A', title, body: '', category: 'event', featureType: 'beatmap_review',
      author: { avatar: '', username: 'me' }, publishedAt: 1 },
    comments: [], review: {},
  }).mockRejectedValue(new Error('offline'));
  view('A');
  await h.refresh();
  expect(view('A').some(e => e.children === title)).toBe(true);
  await h.refresh();
  expect(view('A').some(e => e.children === title)).toBe(true);
  view('B');
  await h.refresh();
  expect(view('B').some(e => e.children === 'offline')).toBe(true);
});

it.each([401, 403, 404, 500])('handles HTTP %i during a silent detail refresh', async status => {
  const postId = 'event/1';
  const view = () => {
    h.cursor = 0;
    h.effects = [];
    return elements(EventFeedSection({ postId, onSelectPost: vi.fn() }));
  };
  h.detail.mockReset().mockResolvedValueOnce({
    post: { id: postId, title: 'old detail', body: '', category: 'event', featureType: 'none',
      author: { avatar: '', username: 'mapper' }, publishedAt: 1 }, comments: [],
  }).mockResolvedValueOnce(Response.json({ error: 'server error' }, { status }));
  view();
  await h.refresh();
  expect(view().some(e => e.children === 'old detail')).toBe(true);
  await h.refresh();
  expect(fetch).toHaveBeenLastCalledWith('/api/events/posts/event%2F1', {
    credentials: 'include', signal: expect.any(AbortSignal),
  });
  const result = view().map(e => e.children);
  expect(result.includes('old detail')).toBe(status === 500);
  if (status === 404) expect(result).toContain('文章不存在或已被删除');
  if (status === 401 || status === 403) expect(result).toContain('server error');
});

it('forgets a locally deleted detail before any realtime notification', async () => {
  const select = vi.fn(), id = 'deleted-A';
  vi.stubGlobal('window', {setTimeout, clearTimeout});
  h.user = {id:1,role:'admin'};
  h.detail.mockReset().mockResolvedValueOnce({post:{id,canEdit:true,canDelete:true,title:'A',body:'',category:'news',author:{avatar:'',username:'me'},publishedAt:1},comments:[]}).mockResolvedValue(null);
  h.remove.mockResolvedValue(undefined);
  const view = () => { h.cursor = 0; h.effects = []; return elements(EventFeedSection({postId:id,onSelectPost:select})); };
  view();
  await h.refresh();
  const remove = view().find(e => e.type === 'button' && Array.isArray(e.children) && e.children.includes('删除'));
  expect(remove?.click).toBeTypeOf('function');
  remove!.click!();
  view().find(e => e.type === 'button' && e.children === '确认')!.click!();
  await vi.waitFor(() => expect(select).toHaveBeenCalledWith(null));
  expect(h.remove).toHaveBeenCalledWith(id);
  const reopened = view();
  expect(reopened.some(e => e.type === 'h1' && e.children === 'A')).toBe(false);
  h.effects.forEach(effect => effect());
  await vi.waitFor(() => expect(h.detail).toHaveBeenCalledTimes(2));
});
