import { AudioLines } from 'lucide-react';

/** The shared project mark and wordmark, using the editor branding. */
export function BrandLogo({ wordmarkClassName = '' }: { wordmarkClassName?: string }) {
  return <>
    <AudioLines size={21} className="shrink-0 text-[#FF66AB]" aria-hidden="true" data-brand-mark="hitsoundbox" />
    <span className={`whitespace-nowrap text-[13px] font-[650] tracking-normal ${wordmarkClassName}`} data-brand-wordmark="hitsoundbox">HitsoundBox</span>
  </>;
}
