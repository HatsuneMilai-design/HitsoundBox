import { useDeviceAdaptation } from '@/lib/useDeviceAdaptation';
import { useState } from 'react';
import { useStore } from '@/store';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { FavoriteButton } from '@/components/social/widgets';
import { FileAudio, Globe2, Lock, Star, Download, Info } from 'lucide-react';
import { libraryZipUrl } from '@/lib/api';
import type { CommunityLibrary } from '@/types';

export function LibraryCard({
  lib,
  onOpen,
  ownerView = false,
}: {
  lib: CommunityLibrary;
  onOpen?: () => void;
  /** owner 视角（个人主页）：显示 已驳回 等仅本人可见的徽章 */
  ownerView?: boolean;
}) {
  const adaptDevice = useDeviceAdaptation();
  const [coverOk, setCoverOk] = useState(true);
  const setViewUser = useStore((s) => s.setViewUser);
  const openLibraryDetail = useStore((s) => s.openLibraryDetail);
  const srcBadge = (() => {
    if (lib.is_system) return null;
    if (lib.verification_status === 'pending')
      return (
        <span className={adaptDevice ? "shrink-0 whitespace-nowrap rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300" : "rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-300"}>
          {lib.source_type === 'reupload' ? '转载·待审核' : '原创·待审核'}
        </span>
      );
    if (lib.verification_status === 'rejected')
      return ownerView ? (
        <span className={adaptDevice ? "shrink-0 whitespace-nowrap rounded-full bg-red-500/15 px-1.5 py-0.5 text-[10px] text-red-400" : "rounded-full bg-red-500/15 px-1.5 py-0.5 text-[10px] text-red-400"}>
          已驳回
        </span>
      ) : null;
    if (lib.source_type === 'reupload') {
      return (
        <span className={adaptDevice ? "shrink-0 whitespace-nowrap rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300" : "rounded-full bg-sky-500/15 px-1.5 py-0.5 text-[10px] text-sky-300"}>
          转载·已通过
        </span>
      );
    }
    return (
      <span className={adaptDevice ? "shrink-0 whitespace-nowrap rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300" : "rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300"}>
        原创
      </span>
    );
  })();
  return (
    <div
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onOpen?.();
        }
      }}
      className={adaptDevice ? "group relative min-w-0 cursor-pointer overflow-hidden rounded-xl border border-[#28243c] bg-[#12111f] text-left transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:border-[#FF66AB]/50 hover:shadow-[0_10px_28px_-14px_rgba(255,102,171,0.45)] active:scale-[0.99]" : "group relative cursor-pointer overflow-hidden rounded-xl border border-[#28243c] bg-[#12111f] text-left transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:border-[#FF66AB]/50 hover:shadow-[0_10px_28px_-14px_rgba(255,102,171,0.45)] active:scale-[0.99]"}
      data-testid="library-card"
      aria-label={lib.library_name}
    >
      <div className="relative h-28 w-full">
        {lib.cover_image && coverOk ? (
          <img
            src={`/api/libraries/${lib.id}/cover`}
            alt={lib.library_name}
            className="h-full w-full object-cover"
            onError={() => setCoverOk(false)}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-linear-to-br/srgb from-[#FF66AB]/40 via-[#7a2d55]/30 to-[#12111f]">
            <span className="text-3xl font-bold text-white/70">
              {lib.library_name.slice(0, 1).toUpperCase()}
            </span>
          </div>
        )}
        <div className="absolute inset-x-0 bottom-0 bg-linear-to-t/srgb from-black/85 to-transparent px-3 pb-1.5 pt-6">
          <div className="truncate text-sm font-semibold text-white">{lib.library_name}</div>
        </div>
        {lib.visibility === 'private' && (
          <span className="absolute right-2 top-2 flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[10px] text-zinc-300">
            <Lock className="h-2.5 w-2.5" /> private
          </span>
        )}
      </div>
      <div className="space-y-1.5 p-3">
        <div className="flex items-center gap-2 text-xs text-zinc-400">
          <Avatar className="h-5 w-5">
            <AvatarImage src={lib.owner_avatar || undefined} alt={lib.owner_username ?? ''} />
            <AvatarFallback className="bg-[#28243c] text-[9px] text-white">
              {(lib.owner_username ?? '?').slice(0, 1).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <span
            className={adaptDevice ? "min-w-0 flex-1 truncate hover:text-[#FF66AB] hover:underline" : "truncate hover:text-[#FF66AB] hover:underline"}
            title={`查看 ${lib.owner_username ?? ''} 的主页`}
            onClick={(e) => {
              e.stopPropagation();
              if (lib.owner_osu_id) setViewUser(lib.owner_osu_id);
            }}
          >
            {lib.owner_username ?? '未知用户'}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1 text-zinc-500">
            <FileAudio className="h-3 w-3" />
            {lib.file_count ?? 0}
          </span>
        </div>
        <div className={adaptDevice ? "flex flex-wrap items-center gap-x-1.5 gap-y-2 text-[10px] text-zinc-600" : "flex items-center gap-1.5 text-[10px] text-zinc-600"}>
          <Globe2 className="h-3 w-3 shrink-0" />
          <span className={adaptDevice ? 'whitespace-nowrap' : undefined}>{new Date(lib.created_at).toLocaleDateString()}</span>
          {srcBadge}
          {lib.version && (
            <span className={adaptDevice ? "shrink-0 whitespace-nowrap rounded-full bg-[#28243c] px-1.5 py-0.5 text-[10px] tabular-nums text-zinc-400" : "rounded-full bg-[#28243c] px-1.5 py-0.5 text-[10px] tabular-nums text-zinc-400"}>
              v{lib.version}
            </span>
          )}
          {/* H2-2: social stats + favorite */}
          <span className="ml-auto flex shrink-0 items-center gap-2 text-zinc-500">
            <span className="flex items-center gap-0.5" title={`评分（${lib.rating_count ?? 0} 人）`}>
              <Star className="h-3 w-3 text-amber-300" />
              <span className="tabular-nums">
                {lib.avg_rating != null ? lib.avg_rating.toFixed(1) : '—'}
              </span>
            </span>
            {lib.is_system ? (
              <span className="flex items-center gap-0.5" title="整库下载次数">
                <Download className="h-3 w-3" />
                <span className="tabular-nums">{lib.downloads ?? 0}</span>
              </span>
            ) : (
              <a
                href={libraryZipUrl(lib.id)}
                download
                onClick={(e) => e.stopPropagation()}
                className="flex items-center gap-0.5 text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:text-[#FF66AB] active:scale-95"
                title="下载整库 ZIP（超过 300MB 时请逐文件下载）"
                aria-label={`下载整库 ${lib.library_name}`}
              >
                <Download className="h-3 w-3" />
                <span className="tabular-nums">{lib.downloads ?? 0}</span>
              </a>
            )}
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); openLibraryDetail(lib); }}
              className="flex h-4 w-4 items-center justify-center rounded text-zinc-500 transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:text-[#FF66AB] active:scale-90 cursor-pointer"
              title="详情、评分与评论"
              aria-label={`查看 ${lib.library_name} 详情`}
            >
              <Info className="h-3.5 w-3.5" />
            </button>
            <FavoriteButton
              targetType="library"
              targetId={String(lib.id)}
              initialCount={lib.favorite_count ?? 0}
            />
          </span>
        </div>
        {lib.tags && (
          <div className="flex flex-wrap gap-1">
            {lib.tags
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean)
              .slice(0, 4)
              .map((t) => (
                <span key={t} className="rounded-full bg-[#28243c] px-1.5 py-0.5 text-[10px] text-zinc-400">
                  {t}
                </span>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}
