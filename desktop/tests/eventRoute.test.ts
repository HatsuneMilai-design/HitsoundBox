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

it('routes the desktop mod-queue notification to the queue tab for its owner', async () => {
  const { readFileSync } = await import('node:fs');
  const sidebar = readFileSync('src/desktop/Sidebar.tsx','utf8');
  expect(sidebar).toMatch(/if \(n\.type === 'mod_queue_submission'[^{}]+\{\s*openModQueue\(n\.payload\.queueOsuId \?\? null, 'queues'\)/);
  const store = useStore.getState();
  store.openEventPost('post-1');
  store.openModQueue(123,'queues');
  expect(useStore.getState()).toMatchObject({view:'modqueue',modQueueTab:'queues',modQueueOsuId:123,eventPostId:null});
});
