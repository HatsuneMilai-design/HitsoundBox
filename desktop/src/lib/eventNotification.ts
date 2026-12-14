import type { NotificationItem } from '../types';

export function eventNotification(n: NotificationItem) {
  const title = n.payload.title ?? '活动动态';
  const who = n.payload.from?.username ?? '有人';
  const postId = n.payload.postId ?? null;
  switch (n.type) {
    case 'event_post_published':
      return { postId, text: '新动态：「' + title + '」' };
    case 'event_post_comment':
      return { postId, text: who + ' 评论了动态「' + title + '」' };
    case 'event_post_reply':
      return { postId, text: who + ' 回复了你在「' + title + '」中的评论' };
    case 'newcomer_event_review':
      return { postId: postId ?? 'newcomer-event', text: who + ' 审核了你的活动投稿「' + (n.payload.title ?? '谱面') + '」' };
    default:
      return null;
  }
}
