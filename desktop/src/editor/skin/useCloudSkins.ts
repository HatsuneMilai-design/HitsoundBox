import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useStore } from '@/store';
import { apiSessionVersion } from '@/lib/api';
import { createSkinCloudApi } from './skinCloudApi';
import type { CloudSkinSummary } from './skinCloudPolicy';
import type { ImportedSkin } from './types';

interface LocalSkins { skins: ImportedSkin[]; install(skin: ImportedSkin, activate?: boolean, assertCurrent?: () => void): Promise<void> }
/** Requests belong to a fixed login generation. Local copies never change merely on login/logout. */
export function useCloudSkins(local: LocalSkins) {
  const user = useStore(s => s.user);
  const identity = user ? `${user.id}:${user.role}:${user.status}:${apiSessionVersion()}` : '';
  const currentIdentity = useRef(identity); currentIdentity.current = identity;
  const localRef = useRef(local); localRef.current = local;
  const [state, setState] = useState<{ owner: string; skins: CloudSkinSummary[]; loading: boolean; busy: boolean; error: string | null }>({ owner: '', skins: [], loading: false, busy: false, error: null });
  const generation = useRef(0), busy = useRef(false);
  const controllers = useRef(new Set<AbortController>());

  const reloadCloud = useCallback(async () => {
    if (!user) return;
    const serial = ++generation.current, owner = identity, version = apiSessionVersion();
    const control = new AbortController(); controllers.current.add(control);
    const check = () => { if (currentIdentity.current !== owner || version !== apiSessionVersion() || control.signal.aborted) throw new Error('登录账号已变化'); };
    setState(s => ({ ...s, owner, loading: true, error: null, skins: s.owner === owner ? s.skins : [] }));
    try {
      const skins = await createSkinCloudApi(user.id, check, fetch, control.signal).list(); check();
      if (serial === generation.current) setState(s => ({ ...s, owner, skins, loading: false }));
    } catch (error) {
      if (currentIdentity.current === owner && !control.signal.aborted && serial === generation.current) setState(s => ({ ...s, loading: false, error: error instanceof Error ? error.message : '云端皮肤读取失败' }));
    } finally { controllers.current.delete(control); }
  }, [identity, user]);

  useEffect(() => {
    void reloadCloud();
    const pending = controllers.current;
    return () => { for (const c of pending) c.abort(); pending.clear(); };
  }, [reloadCloud]);

  const run = async (action: (api: ReturnType<typeof createSkinCloudApi>, check: () => void) => Promise<string>) => {
    if (!user || busy.current) return;
    busy.current = true;
    const owner = identity, version = apiSessionVersion(), control = new AbortController(); controllers.current.add(control);
    const check = () => { if (currentIdentity.current !== owner || version !== apiSessionVersion() || control.signal.aborted) throw new Error('登录账号已变化'); };
    setState(s => ({ ...s, owner, busy: true, error: null }));
    try {
      const message = await action(createSkinCloudApi(user.id, check, fetch, control.signal), check); check();
      toast.success(message); await reloadCloud();
    } catch (error) {
      if (currentIdentity.current === owner && !control.signal.aborted) setState(s => ({ ...s, error: error instanceof Error ? error.message : '云端皮肤操作失败，请重试' }));
    } finally {
      controllers.current.delete(control); busy.current = false;
      if (currentIdentity.current === owner) setState(s => ({ ...s, busy: false }));
    }
  };
  return {
    loggedIn: !!user, cloudSkins: state.owner === identity ? state.skins : [], cloudLoading: !!user && (state.owner !== identity || state.loading),
    cloudBusy: state.owner === identity && state.busy, cloudError: state.owner === identity ? state.error : null, reloadCloud,
    upload: (id: string) => run(async api => {
      const skin = localRef.current.skins.find(s => s.id === id); if (!skin) throw new Error('本机皮肤不存在，请刷新');
      await api.upload(skin); return '皮肤已上传云端，本机副本已保留';
    }),
    download: (id: string) => run(async (api, check) => {
      const skin = await api.download(id); check(); await localRef.current.install(skin, false, check); check(); return '皮肤已保存到本机，可在本机皮肤中使用';
    }),
    removeCloud: (id: string) => run(async api => { await api.remove(id); return '云端皮肤已删除，本机副本已保留'; }),
  };
}
