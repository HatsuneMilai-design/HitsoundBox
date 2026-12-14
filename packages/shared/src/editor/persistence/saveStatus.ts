export interface SaveReceipt {
  projectId: string;
  revision: number;
  at: number;
  userId?: number;
  error?: string;
  pending?: boolean;
}
export interface SaveStatus { local: SaveReceipt | null; cloud: SaveReceipt | null }
export const EMPTY_SAVE_STATUS: SaveStatus = { local: null, cloud: null };

export function describeSaveStatus(status: SaveStatus, projectId: string | null, revision: number, userId: number | null, busy: string | null) {
  const local = status.local?.projectId === projectId ? status.local : null;
  const cloud = status.cloud?.projectId === projectId && status.cloud.userId === userId ? status.cloud : null;
  const cached = local?.revision === revision && !local.error;
  if (busy && (cloud?.pending || busy === '正在读取…')) return { text: busy, tone: 'busy', detail: cached ? '当前修改已暂存本机。' : '正在保存快照；后续修改仍需另行保存。' };
  if (local?.error) return { text: '本机保存失败', tone: 'error', detail: local.error };
  if (cloud?.error) return { text: '云端保存失败', tone: 'error', detail: `${cached ? '当前修改已暂存本机。' : '仍有修改等待本机暂存。'}${cloud.error}，可重试保存。` };
  if (cloud?.revision === revision && !cloud.pending && cached) return { text: '已保存云端', tone: 'saved', detail: `本机与云端均已保存（${new Date(cloud.at).toLocaleTimeString()}）。` };
  if (cached) return { text: userId === null ? '已暂存本机' : '本机已暂存 · 未同步', tone: 'local', detail: `本机暂存于 ${new Date(local.at).toLocaleTimeString()}。${userId === null ? '登录后可保存云端。' : '点击此处保存到云端。'}` };
  return { text: '修改尚未暂存', tone: 'pending', detail: '正在等待本机缓存完成。' };
}
