import type { SoundReuseCounts } from '../types';

/** 只统计可见匹配，不把未匹配数量称为实际新增存储。 */
export default function SoundReuseSummary({ reusedFiles, newFiles }: SoundReuseCounts) {
  const valid = (value: number | undefined): value is number => Number.isSafeInteger(value) && (value ?? -1) >= 0;
  const counts = [valid(reusedFiles) ? `复用站内音效 ${reusedFiles} 个` : '', valid(newFiles) ? `待收录文件 ${newFiles} 个` : ''].filter(Boolean);
  return <p className="text-xs leading-relaxed text-zinc-400">
    {counts.length ? <span className="block text-[#d892b0]">{counts.join(' · ')}</span> : null}
    数量按可查看的音效匹配。相同内容会直接引用站内音效，保留本库的文件名和目录，并标注可查看的来源音效库。
  </p>;
}
