import { expect, it } from 'vitest';
import { eventNotification } from '../src/lib/eventNotification';
import { useStore } from '../src/store';
import { pathForRoute, routeFromPath } from '../src/lib/route';

it('round trips event detail, index, legacy and queue routes', () => {
  for (const [path, id] of [['/events', null], ['/events/POST-1234', 'post-1234'], ['/newcomer-event', 'newcomer-event']] as const) {
    const route = routeFromPath(path);
    expect(route).toEqual({ view: 'modqueue', viewUserId: null, modQueueOsuId: null, modQueueTab: 'events', eventPostId: id });
    expect(pathForRoute(route)).toBe(id ? '/events/' + id : '/events');
    expect(pathForRoute({ ...route, modQueueTab: 'queues' })).toBe('/mod-queue');
  }
  expect(routeFromPath('/events/abc').view).toBe('library');
});

it('carries notification targets through the store and clears details on exit', () => {
  const store = useStore.getState();
  for (const [type,postId,target] of [
    ['event_post_published','post-1','post-1'], ['event_post_comment','post-2','post-2'],
    ['event_post_reply','post-3','post-3'], ['newcomer_event_review',undefined,'newcomer-event'],
    ['newcomer_event_review','post-4','post-4'],
  ] as const) {
    const event = eventNotification({ type, payload: {postId}, id: 1, user_id: 1, created_at: '', read_at: null });
    expect(event?.postId).toBe(target);
    expect(store.openEventPost(event!.postId)).toBe(true);
    expect(useStore.getState()).toMatchObject({view: 'modqueue', modQueueTab: 'events', eventPostId: target});
    store.setView('library');
    expect(useStore.getState().eventPostId).toBeNull();
  }
  for (const leave of [() => store.setViewUser(1), () => store.navigateChangelog(null), () => store.navigateLibrary('official')]) {
    store.openEventPost('post-5');
    leave();
    expect(useStore.getState().eventPostId).toBeNull();
  }
});

it('reads filtered timeline pages in batches of 50 and bounds the archive at 500', async () => {
  const { fetchEventTimeline, safeIsoDate } = await import('../src/lib/eventPostsApi');
  const offsets: number[] = [];
  const fetchPage = async (input: string | URL | Request) => {
    const url = new URL(String(input),'https://local.test');
    const offset = Number(url.searchParams.get('offset'));
    offsets.push(offset);
    expect(url.searchParams.get('limit')).toBe('50');
    expect(url.searchParams.get('q')).toBe('winter');
    return Response.json({posts:Array.from({length:50},(_,i)=>({id:String(offset+i)})), total:600});
  };
  const previous = globalThis.fetch;
  globalThis.fetch = fetchPage;
  try {
    const rows = await fetchEventTimeline({q:'winter'});
    expect(rows).toHaveLength(500);
    expect(offsets).toEqual([0,50,100,150,200,250,300,350,400,450]);
    expect(safeIsoDate(1e20)).toBeUndefined();
    expect(safeIsoDate(0)).toBe('1970-01-01T00:00:00.000Z');
  } finally { globalThis.fetch = previous; }
});
