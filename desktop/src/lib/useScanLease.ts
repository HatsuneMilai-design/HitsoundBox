import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { cancelScanUploadApi } from './api';

/** 扫描暂存随窗口释放；成功转正式后只清除本地引用，不再发送取消请求。 */
export function useScanLease<T extends { uploadId: string }>(active = true) {
  const [scan, setScan] = useState<T | null>(null);
  const lease = useRef<T | null>(null);
  const mounted = useRef(true);
  const enabled = useRef(active);
  const consuming = useRef(false);
  const releaseRequested = useRef(false);
  const discard = useCallback(async (uploadId: string) => {
    try { await cancelScanUploadApi(uploadId); }
    catch (error) {
      toast.error(`暂存清理失败，将保留到过期：${error instanceof Error ? error.message : String(error)}`);
    }
  }, []);
  const release = useCallback(async () => {
    if (consuming.current) { releaseRequested.current = true; return; }
    const previous = lease.current;
    lease.current = null;
    releaseRequested.current = false;
    if (mounted.current) setScan(null);
    if (previous) await discard(previous.uploadId);
  }, [discard]);
  const adopt = useCallback(async (next: T) => {
    await release();
    if (!mounted.current || !enabled.current) { await discard(next.uploadId); return; }
    lease.current = next;
    setScan(next);
  }, [release, discard]);
  const consume = useCallback(async <R,>(operation: (upload: T) => Promise<R>): Promise<R> => {
    const current = lease.current;
    if (!current || consuming.current) throw new Error('请先选择并扫描压缩包');
    consuming.current = true;
    try {
      const result = await operation(current);
      lease.current = null;
      if (mounted.current) setScan(null);
      return result;
    } finally {
      consuming.current = false;
      if (!mounted.current || !enabled.current || releaseRequested.current) await release();
    }
  }, [release]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      void release();
    };
  }, [release]);
  useEffect(() => {
    enabled.current = active;
    if (!active) void release();
  }, [active, release]);
  return { scan, adopt, release, consume };
}
