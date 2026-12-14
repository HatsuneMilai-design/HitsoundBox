import { create } from 'zustand';
import { toast } from 'sonner';
import {
  apiSessionVersion,
  fetchNotificationPrefsApi,
  saveNotificationPrefsApi,
} from '@/lib/api';
import type { NotificationPreferences } from '@/types';

export interface NotificationPrefsState {
  userId: number | null;
  notifyUpdates: boolean;
  notifyFollowedLive: boolean;
  loading: boolean;
  saving: boolean;
  loaded: boolean;
  reset: () => void;
}

export const useNotificationPrefsStore = create<NotificationPrefsState>()((set) => ({
  userId: null,
  notifyUpdates: false,
  notifyFollowedLive: false,
  loading: false,
  saving: false,
  loaded: false,
  reset: () =>
    set({
      userId: null,
      notifyUpdates: false,
      notifyFollowedLive: false,
      loading: false,
      saving: false,
      loaded: false,
    }),
}));

let fetchGeneration = 0;

export async function syncNotificationPrefs(userId: number | null | undefined): Promise<void> {
  const gen = ++fetchGeneration;
  if (!userId) {
    useNotificationPrefsStore.getState().reset();
    return;
  }
  const sessionVer = apiSessionVersion();
  const prev = useNotificationPrefsStore.getState();
  const sameUser = prev.userId === userId;
  useNotificationPrefsStore.setState({
    userId,
    loading: true,
    ...(sameUser
      ? {}
      : {
          notifyUpdates: false,
          notifyFollowedLive: false,
          loaded: false,
        }),
  });
  try {
    const prefs = await fetchNotificationPrefsApi();
    if (gen !== fetchGeneration || apiSessionVersion() !== sessionVer) return;
    useNotificationPrefsStore.setState({
      userId,
      notifyUpdates: Boolean(prefs.notifyUpdates),
      notifyFollowedLive: Boolean(prefs.notifyFollowedLive),
      loading: false,
      loaded: true,
    });
  } catch {
    if (gen !== fetchGeneration || apiSessionVersion() !== sessionVer) return;
    useNotificationPrefsStore.setState({ loading: false });
  }
}

export async function updateNotificationPrefs(
  patch: Partial<NotificationPreferences>,
  options?: { silentError?: boolean },
): Promise<NotificationPreferences | null> {
  const prev = useNotificationPrefsStore.getState();
  if (!prev.userId) return null;

  const targetUserId = prev.userId;
  const sessionVer = apiSessionVersion();
  const optimistic: NotificationPreferences = {
    notifyUpdates: patch.notifyUpdates ?? prev.notifyUpdates,
    notifyFollowedLive: patch.notifyFollowedLive ?? prev.notifyFollowedLive,
  };
  useNotificationPrefsStore.setState({
    notifyUpdates: optimistic.notifyUpdates,
    notifyFollowedLive: optimistic.notifyFollowedLive,
    saving: true,
  });

  try {
    const saved = await saveNotificationPrefsApi(patch);
    if (
      useNotificationPrefsStore.getState().userId !== targetUserId ||
      apiSessionVersion() !== sessionVer
    ) {
      return null;
    }
    fetchGeneration++;
    useNotificationPrefsStore.setState({
      notifyUpdates: Boolean(saved.notifyUpdates),
      notifyFollowedLive: Boolean(saved.notifyFollowedLive),
      saving: false,
      loaded: true,
    });
    return saved;
  } catch (err) {
    if (
      useNotificationPrefsStore.getState().userId === targetUserId &&
      apiSessionVersion() === sessionVer
    ) {
      useNotificationPrefsStore.setState({
        notifyUpdates: prev.notifyUpdates,
        notifyFollowedLive: prev.notifyFollowedLive,
        saving: false,
      });
      if (!options?.silentError) {
        toast.error(err instanceof Error ? err.message : '保存通知设置失败');
      }
    }
    return null;
  }
}
