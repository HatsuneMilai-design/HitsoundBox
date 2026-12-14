import { useEffect, useState } from 'react';
import { Download, Loader2, Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { fetchRevisionApi, revisionFileUrl } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import type { LibraryFileRow } from '@/types';
import SoundSourceAttribution from './SoundSourceAttribution';

type PreviewData = { version: string; files: LibraryFileRow[]; totalSize: number };
export default function RevisionPreview({ libraryId, libraryName, revisionId, version, open, onOpenChange }: {
  libraryId: number; libraryName: string; revisionId?: string | null; version?: string;
  open: boolean; onOpenChange: (open: boolean) => void;
}) {
  const key = `${libraryId}:${revisionId ?? 'initial'}`;
  const [loaded, setLoaded] = useState<{ key: string; data: PreviewData } | null>(null);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const [playing, setPlaying] = useState<{ key: string; path: string } | null>(null);
  useEffect(() => {
    if (!open) return;
    let active = true;
    const request = fetchRevisionApi(libraryId, revisionId ?? 'initial').then(result => ({
        version: result.revision.version, files: result.files, totalSize: result.revision.total_size,
      }));
    void request.then(data => { if (active) { setLoaded({ key, data }); setError(null); } })
      .catch(reason => { if (active) setError({ key, message: reason instanceof Error ? reason.message : '预览加载失败' }); });
    return () => { active = false; };
  }, [open, key, libraryId, revisionId]);
  const data = loaded?.key === key ? loaded.data : null;
  const message = error?.key === key ? error.message : null;
  const fileUrl = (path: string, download = false) => revisionFileUrl(libraryId, revisionId ?? 'initial', path, download);
  const close = (next: boolean) => {
    if (!next) setPlaying(null);
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="border-[#28243c] bg-[#12111f] text-zinc-200 sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>候审预览 — {libraryName} · v{data?.version ?? version ?? '…'}</DialogTitle>
        </DialogHeader>
        {message ? <p className="text-sm text-red-400">{message}</p> : !data ? (
          <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin" /></div>
        ) : (
          <>
            <div className="max-h-80 space-y-1 overflow-y-auto">
              {data.files.map(file => (
                <div key={file.path} className="flex items-center gap-2 rounded border border-[#28243c] bg-[#0e0d18] px-3 py-2 text-xs">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate" title={file.path}>{file.path}</span>
                    <SoundSourceAttribution source={file.source} currentLibraryId={libraryId} onNavigate={() => close(false)} />
                  </span>
                  <span className="shrink-0 text-zinc-500">{formatBytes(file.size)}</span>
                  <Button variant="ghost" size="sm" className="h-7 px-2 hover:bg-[#28243c] hover:text-zinc-100" onClick={() => setPlaying({ key, path: file.path })}>
                    <Play className="h-3 w-3" />试听
                  </Button>
                  <a href={fileUrl(file.path, true)} className="flex items-center gap-1 rounded px-2 py-1.5 hover:bg-[#28243c]" download>
                    <Download className="h-3 w-3" />下载
                  </a>
                </div>
              ))}
              {data.files.length === 0 && <p className="py-6 text-center text-zinc-500">没有音频文件</p>}
            </div>
            {open && playing?.key === key && (
              <div className="space-y-2 border-t border-[#28243c] pt-3">
                <p className="truncate text-xs text-zinc-400">{playing.path}</p>
                <audio key={`${key}:${playing.path}`} src={fileUrl(playing.path)} controls autoPlay preload="none" className="h-9 w-full" />
              </div>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
