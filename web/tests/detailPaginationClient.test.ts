import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, isValidElement, type ComponentType, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { fetchEventCommentsPage, fetchEventPostDetailApi, fetchEventReviewsPage } from '@shared/lib/eventPostsApi';
import { appendUniqueItems, fetchModQueueByUserApi } from '@shared/lib/modQueueApi';
import ModQueuePage from '../src/pages/ModQueuePage';

const store = vi.hoisted(() => ({ user: null as { id:number; osu_id:number; role:string }|null, view:'modqueue' }));
vi.mock('@/store', () => ({useStore: (select:(s:typeof store)=>unknown) => select(store)}));
vi.mock('@/components/TopBar', () => ({default:()=>null}));
vi.mock('@/components/events/EventFeedSection', () => ({default:()=>null}));
vi.mock('@/components/events/EventMarkdownBody', () => ({default:()=>null}));
vi.mock('@/components/events/EventMarkdownEditor', () => ({default:()=>null}));
vi.mock('@/lib/siteEvents',()=>({useActivePageRefresh:()=>{}}));
vi.mock('@/lib/pageTransition',()=>({usePageReady:()=>{}}));
vi.mock('@/lib/beatmapPreview',()=>({subscribeBeatmapPreview:()=>()=>{},stopBeatmapPreview:()=>{},beatmapPreviewId:()=>null}));
afterEach(()=>{store.user=null;vi.unstubAllGlobals();});
const cursor='A+/=% &?#+中文';
const postId='活动/1 ?';
const postPath='/api/events/posts/'+encodeURIComponent(postId);
const ok=(value:unknown)=>Response.json(value);

describe('双端共用详情分页请求',()=>{
  it('首屏无分页参数并携带当前凭据，使用完整且转义的文章 ID',async()=>{
    const first={post:{id:postId},comments:[],commentsNextCursor:cursor,review:{submissions:[],nextCursor:cursor}};
    const queue={submissions:[],nextCursor:cursor};
    const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(ok(first)).mockResolvedValueOnce(ok(queue));
    vi.stubGlobal('fetch',fetcher);
    const signal=new AbortController().signal;
    expect(await fetchEventPostDetailApi(postId,signal)).toEqual(first);
    expect(await fetchModQueueByUserApi(9)).toEqual(queue);
    expect(fetcher.mock.calls).toEqual([[postPath,{credentials:'include',signal}],['/api/mod-queues/by-user/9',{credentials:'include'}]]);
  });
  it.each([
    [`${postPath}/comments`,'commentsCursor',()=>fetchEventCommentsPage(postId,cursor),{comments:[],commentsNextCursor:null}],
    [`${postPath}/review`,'reviewCursor',()=>fetchEventReviewsPage(postId,cursor),{submissions:[],nextCursor:null}],
    ['/api/mod-queues/by-user/9','cursor',()=>fetchModQueueByUserApi(9,cursor),{submissions:[],nextCursor:null}],
  ] as const)('下一页 %s 仅传该资源游标，服务端解码后逐字相同',async(path,param,request,page)=>{
    const fetcher=vi.fn<typeof fetch>().mockResolvedValueOnce(ok(page));vi.stubGlobal('fetch',fetcher);
    expect(await request()).toEqual(page);
    const [url,init]=fetcher.mock.calls[0],parsed=new URL(String(url),'https://example.test');
    expect(parsed.pathname).toBe(path);expect([...parsed.searchParams]).toEqual([[param,cursor]]);
    expect(parsed.hash).toBe('');expect(init?.credentials).toBe('include');
  });
  it('向后追加保留既有顺序，重复 ID 使用新页的最新值且不修改原数组',()=>{
    const prev=[{id:'a',v:1},{id:'b',v:1}];
    const page=[{id:'b',v:2},{id:'c',v:1},{id:'c',v:2},{id:'d',v:1}];
    expect(appendUniqueItems(prev,page)).toEqual([{id:'a',v:1},{id:'b',v:2},{id:'c',v:2},{id:'d',v:1}]);
    expect(prev).toEqual([{id:'a',v:1},{id:'b',v:1}]);expect(page).toHaveLength(4);
  });
});

type Props={nextLabel?:string;onLoadMore?:()=>void;children?:ReactNode;disabled?:boolean;onClick?:()=>void};
function items(node:ReactNode):ReactNode[] {
  if(Array.isArray(node))return node.flatMap(items);
  if(isValidElement<Props>(node))return [node,...items(node.props.children)];
  return [node];
}
const queue=(title:string,nextCursor:string|null)=>({
  queue:{name:'Queue',description:'',owner:{osuId:9,username:'Owner',avatar:''},maxPending:10,pendingCount:1,readCount:0,isOpen:true},
  submissions:[{id:title,title,status:'unread',sourceType:'link',createdAt:1,submitter:{osuId:22,username:'Mapper',avatar:''}}],
  nextCursor,viewerRole:'user',listHidden:true,myPendingCount:1,perSubmitterCap:1,
});
it.each([['换号','user',2],['同账号降权','admin',1]] as const)('加载更多未返回时%s，新首屏和旧身份的迟到下一页不混合',async(_name,oldRole,nextId)=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  vi.stubGlobal('window',{HTMLIFrameElement:class{},addEventListener:vi.fn(),removeEventListener:vi.fn(),location:{origin:'https://example.test'}});
  const pending:{url:string;signal?:AbortSignal|null;finish:(body:unknown)=>void}[]=[];
  vi.stubGlobal('fetch',vi.fn<typeof fetch>(async (input,init)=>{
    const url=String(input);
    if(url==='/api/mod-queues/me')return ok({queue:null});
    return new Promise<Response>(resolve=>pending.push({url,signal:init?.signal,finish:body=>resolve(ok(body))}));
  }));
  const container={nodeType:1,tagName:'DIV',addEventListener:vi.fn(),ownerDocument:{addEventListener:vi.fn()}} as unknown as HTMLDivElement;
  const root=createRoot(container);let tree:ReactNode;let target=9;
  // Exercise the real page, including its keyed viewer boundary, hooks and button handler, without mounting unrelated visual components.
  function Body({page}:{page:ComponentType<{osuId:number}>}){
    tree=(page as (p:{osuId:number})=>ReactNode)({osuId:target});return null;
  }
  function Screen(){const page=ModQueuePage({osuId:target});return createElement(Body,{key:page.key,page:page.type});}
  const button=()=>items(tree).find(n=>isValidElement<Props>(n)&&n.props.nextLabel==='加载更多投稿');
  const render=()=>act(async()=>root.render(createElement(Screen)));
  try{
    store.user={id:1,osu_id:11,role:oldRole};await render();
    expect(pending.map(p=>p.url)).toEqual(['/api/mod-queues/by-user/9']);
    await act(async()=>pending[0].finish(queue('old-private',cursor)));
    const more=button();expect(isValidElement<Props>(more)).toBe(true);
    if(!isValidElement<Props>(more))throw new Error('缺少下一页按钮');
    await act(async()=>more.props.onLoadMore!());
    const busy=button();expect(isValidElement<Props>(busy)&&busy.props.disabled).toBe(true);
    expect(new URL(pending[1].url,'https://test.local').searchParams.get('cursor')).toBe(cursor);
    store.user={id:nextId,osu_id:nextId*11,role:'user'};await render();
    expect(items(tree)).not.toContain('old-private');
    expect(pending[1].signal?.aborted).toBe(true);
    expect(pending[2].url).toBe('/api/mod-queues/by-user/9');
    await act(async()=>pending[2].finish(queue('current-private',null)));
    await act(async()=>pending[1].finish(queue('late-private',null)));
    expect(items(tree)).toContain('current-private');
    expect(items(tree)).not.toContain('late-private');expect(items(tree)).not.toContain('old-private');
    expect(button()).toBeUndefined();

    target=10; await render();
    target=9; await render();
    expect(pending[3].signal?.aborted).toBe(true);
    expect(pending[4].url).toBe('/api/mod-queues/by-user/9');
    expect(items(tree)).not.toContain('current-private');
    await act(async()=>pending[4].finish(queue('fresh-visit',null)));
    await act(async()=>pending[3].finish(queue('stale-visit',null)));
    expect(items(tree)).toContain('fresh-visit');
    expect(items(tree)).not.toContain('stale-visit');
  }finally{await act(async()=>root.unmount());}
});
