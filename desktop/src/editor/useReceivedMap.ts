import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import type { EditorHistory } from './history/history';
import type { EditorProjectStore, ProjectAssetStore } from './persistence/localStore';
import type { TransferApi } from './cloud/transferApi';
import { downloadReceivedMap, writeReceivedMap } from './cloud/transferBundle';
import type { RestoredFile } from './cloud/cloudBundle';
import { deleteMidiTracksByPrefix } from './midi/midiStore';
import { clearTransferRequest, getTransferRequest, notifyTransferUpdates, subscribeTransferRequest } from './cloud/transferInbox';
import { editorInputBlocked } from './editorModal';

interface ReceivedMapDeps {
  ready: boolean;
  userId: number | null;
  api: TransferApi;
  history: EditorHistory;
  projectStore: EditorProjectStore;
  assetStore: ProjectAssetStore;
  prepareProject: (file: RestoredFile) => Promise<() => void>;
  getCurrentProjectId: () => string | null;
  saveCurrent: () => Promise<boolean>;
  /** 捕获原文件 ID，成功替换后再提交丢弃，避免取消／失败时损坏旧资产。 */
  getDiscardCurrent: () => () => Promise<void>;
  isBusy: () => boolean;
  setBusy: (busy: boolean) => void;
}

export function useReceivedMap(deps: ReceivedMapDeps) {
  const request = useSyncExternalStore(subscribeTransferRequest, getTransferRequest, getTransferRequest);
  const latest = useRef(deps);
  useLayoutEffect(() => { latest.current = deps; });
  const active = useRef<AbortController | null>(null);
  const committed = useRef(false);
  const handling = useRef<number | null>(null);
  const lifecycle = useRef({ generation: 0 });
  const confirmations = useRef(new Set<AbortController>());
  const [prompt, setPrompt] = useState<typeof request>(null);
  const [loading, setLoading] = useState(false);
  const [committing, setCommitting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [prevUserId, setPrevUserId] = useState(deps.userId);
  if (prevUserId !== deps.userId) {
    setPrevUserId(deps.userId);
    setPrompt(null);
    setSaving(false);
  }

  const cancel = () => {
    if (committed.current && active.current) return;
    active.current?.abort();
    if (request) clearTransferRequest(request.id, request.requestId);
    setPrompt(null);
  };
  useEffect(() => {
    const instance = lifecycle.current;
    const pendingConfirmations = confirmations.current;
    instance.generation++;
    handling.current = null;
    return () => { instance.generation++; active.current?.abort(); pendingConfirmations.forEach((c) => c.abort()); };
  }, [deps.userId]);

  const load = async (intent: NonNullable<typeof request>, discard = false) => {
    if (intent.userId !== latest.current.userId || getTransferRequest()?.requestId !== intent.requestId) return;
    if (active.current) { handling.current = null; return; }
    const controller = new AbortController();
    active.current = controller;
    committed.current = false;
    setCommitting(false);
    const d = latest.current;
    const epoch = lifecycle.current.generation;
    const originalProjectId = d.getCurrentProjectId();
    const discardOriginal = discard ? d.getDiscardCurrent() : null;
    setPrompt(null);
    setLoading(true);
    d.setBusy(true);
    const current = () => !controller.signal.aborted && latest.current.userId === intent.userId && lifecycle.current.generation === epoch;
    let storedId: string | null = null;
    let applied = false;
    try {
      const restored = await downloadReceivedMap(d.api, intent.id, controller.signal);
      if (!current()) return;
      // 每次成功接收分配独立 ID；重试也不会覆盖此前留下的本机文件。
      restored.record.id = `received_${crypto.randomUUID()}`;
      const apply = await d.prepareProject(restored);
      if (!current()) return;
      await writeReceivedMap(d.projectStore, d.assetStore, restored, controller.signal);
      storedId = restored.record.id;
      if (!current()) return;
      // 同步提交模型及已准备好的全部资产，之后不再提供取消，避免留下半份工程。
      committed.current = true;
      setCommitting(true);
      applied = true;
      apply();
      d.setBusy(false);
      if (!current()) return;
      if (discardOriginal) {
        await discardOriginal();
        // 退回旧文件快照会更新 lastOpened；恢复当前接收文件的启动指针。
        await d.projectStore.touch(restored.record.id);
      }
      if (!current()) return;
      toast.success(`已接收：${restored.record.name}`);
      setLoading(false);
      // 本机提交完成即释放加载意图；确认请求单独限时，不占用下一份收件。
      const confirmation = new AbortController();
      confirmations.current.add(confirmation);
      const timer = window.setTimeout(() => confirmation.abort(), 10_000);
      void d.api.complete(intent.id, confirmation.signal).then(() => {
        if (lifecycle.current.generation === epoch && latest.current.userId === intent.userId) notifyTransferUpdates();
      }).catch(() => {
        if (lifecycle.current.generation === epoch && latest.current.userId === intent.userId) toast.warning('地图已保存在本机，接收确认未送达；请稍后刷新收件箱');
      }).finally(() => { window.clearTimeout(timer); confirmations.current.delete(confirmation); });
    } catch (error) {
      if (current()) toast.error(`接收失败：${error instanceof Error ? error.message : String(error)}，可从「文件 → 收到的地图」重试`);
    } finally {
      if (storedId && !applied) {
        await d.projectStore.delete(storedId).catch(() => {});
        await d.assetStore.deleteAllFor(storedId).catch(() => {});
        await deleteMidiTracksByPrefix(storedId).catch(() => {});
      }
      if (!applied && originalProjectId && latest.current.userId === intent.userId) await d.projectStore.touch(originalProjectId).catch(() => {});
      if (active.current === controller) {
        active.current = null;
        committed.current = false;
        setCommitting(false);
        d.setBusy(false);
        setLoading(false);
      }
      clearTransferRequest(intent.id, intent.requestId);
    }
  };

  useEffect(() => {
    if (!request || !deps.ready || request.userId !== deps.userId || handling.current === request.requestId) return;
    const check = () => {
      if (active.current || latest.current.isBusy() || editorInputBlocked()) return;
      handling.current = request.requestId;
      if (latest.current.history.dirty) setPrompt(request);
      else void load(request);
    };
    check();
    const timer = window.setInterval(() => {
      if (handling.current !== request.requestId) check();
    }, 200);
    return () => window.clearInterval(timer);
    // 读取 latest 防止等待已有弹窗结束时持有旧文件／身份；nonce 只处理一次。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, deps.ready, deps.userId]);

  const saveAndLoad = async () => {
    if (!prompt || saving) return;
    setSaving(true);
    const epoch = lifecycle.current.generation;
    const original = prompt;
    try {
      if (await latest.current.saveCurrent()) {
        if (epoch === lifecycle.current.generation && getTransferRequest()?.requestId === original.requestId && latest.current.userId === original.userId) await load(original);
      }
    } finally { if (epoch === lifecycle.current.generation) setSaving(false); }
  };
  const discardAndLoad = async () => {
    if (!prompt || saving) return;
    const epoch = lifecycle.current.generation;
    setSaving(true);
    try {
      await load(prompt, true);
    } finally { if (epoch === lifecycle.current.generation) setSaving(false); }
  };
  return { prompt, loading, committing, saving, cancel, saveAndLoad, discardAndLoad };
}
