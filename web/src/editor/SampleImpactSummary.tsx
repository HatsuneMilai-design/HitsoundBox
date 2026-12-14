import type { SampleImpact } from './hitsound/sampleImpact';
import { formatTime } from './core/formatTime';

export function SampleImpactSummary({ impact }: { impact: SampleImpact }) {
  const { ranges, changes } = impact;
  return <div className="editor-impact-summary" data-testid="sample-impact-summary" role="status">
    <strong>从此处起生效</strong>
    <div>{impact.selected} 个选中物件；新增 {changes.inserted} 条、修改 {changes.updated} 条绿线</div>
    {ranges.length > 0 ? <>
      {ranges.slice(0, 4).map(r => <div key={r.start}>{formatTime(r.start)} → {formatTime(r.end)}</div>)}
      {ranges.length > 4 && <div>另有 {ranges.length - 4} 段</div>}
      <div>高亮区间内，后续物件会继承此序号；物件自身的显式设置优先。</div>
    </> : <div>{changes.cleared ? `清除 ${changes.cleared} 个物件的独立序号，改为跟随控制点。` : '当前选择已使用此序号，无需改动绿线。'}</div>}
  </div>;
}
