import type { MouseEvent } from 'react';
import type { SoundContentSource } from '@/types';
import { buildLibraryQuery } from '@/lib/libraryUrl';
import { useStore } from '@/store';
import { OFFICIAL_STABLE_SOUNDS, STABLE_INDEX_PREFIX } from '@/lib/officialStable';

const validId = (value: number | undefined): value is number => Number.isSafeInteger(value) && (value ?? 0) > 0;
const ordinaryClick = (event: MouseEvent<HTMLAnchorElement>) => event.button === 0
  && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;

/** 来源由后端按可见性筛选；本组件只负责跳转，不将上传者称为原作者。 */
export default function SoundSourceAttribution({ source, currentLibraryId, beforeNavigate, onNavigate }: {
  source?: SoundContentSource;
  currentLibraryId?: number | null;
  beforeNavigate?: () => Promise<boolean>;
  onNavigate?: () => void;
}) {
  if (!source || !validId(source.libraryId) || source.libraryId === currentLibraryId) return null;
  const stable = source.isSystem && source.path.startsWith(STABLE_INDEX_PREFIX)
    ? OFFICIAL_STABLE_SOUNDS.find(sound => sound.path === source.path.slice(STABLE_INDEX_PREFIX.length)) : undefined;
  const category = stable?.category ?? (source.path.includes('/') ? source.path.slice(0, source.path.lastIndexOf('/')) : '');
  const href = `/?${buildLibraryQuery({ ...(source.isSystem ? {} : { library: source.libraryId }), category })}`;
  const linkClass = 'text-[#d892b0] underline-offset-2 hover:text-[#FF66AB] hover:underline focus-visible:outline focus-visible:outline-1 focus-visible:outline-[#FF66AB]';
  const navigated = () => { useStore.getState().closeLibraryDetail(); onNavigate?.(); };
  return <span className="block min-w-0 truncate text-[10px] leading-4 text-zinc-500" title={`引用自 ${source.ownerName} 的《${source.libraryName}》 · ${source.path}（文件内容一致）`}>
    引用自{' '}{validId(source.ownerOsuId)
      ? <a href={`/user/${source.ownerOsuId}`} className={linkClass} onClick={async event => {
        event.stopPropagation();
        if (!ordinaryClick(event)) return;
        event.preventDefault();
        if (beforeNavigate && !await beforeNavigate()) return;
        if (useStore.getState().setRoute({ view: 'user', viewUserId: source.ownerOsuId! })) navigated();
      }}>{source.ownerName}</a>
      : <span>{source.ownerName}</span>}
    {' 的《'}<a href={href} className={linkClass} onClick={async event => {
      event.stopPropagation();
      if (!ordinaryClick(event)) return;
      event.preventDefault();
      if (beforeNavigate && !await beforeNavigate()) return;
      if (useStore.getState().navigateLibrary(source.isSystem ? 'official' : { kind: 'community', id: source.libraryId }, { category })) navigated();
    }}>{source.libraryName}</a>{'》'}
  </span>;
}
