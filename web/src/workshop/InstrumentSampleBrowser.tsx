import { useEffect, useMemo, useState } from 'react';
import { Loader2, Play, SlidersHorizontal } from 'lucide-react';
import { VirtualList } from '@/editor/VirtualList';
import { INSTRUMENT_SOURCES, type InstrumentPackId } from './instrumentSources';
import { loadInstrumentCatalog, type InstrumentCatalog, type InstrumentSample } from './instrumentCatalog';
import type { DrumSelection } from './DrumSampleBrowser';
import { noteName } from './model';
import { AppSelect } from '@/components/ui/app-select';

export function InstrumentSampleBrowser({ disabled, onEdit, onPreview }: { disabled: boolean; onEdit: (sample: DrumSelection) => void; onPreview: (sample: DrumSelection) => void }) {
  const [catalog, setCatalog] = useState<InstrumentCatalog | null>(null), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const [packId, setPackId] = useState<InstrumentPackId>('upright-kw'), [category, setCategory] = useState('全部'), [query, setQuery] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void loadInstrumentCatalog(controller.signal).then(value => { if (!controller.signal.aborted) { setCatalog(value); setError(''); } }, e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '目录加载失败'); });
    return () => controller.abort();
  }, [retry]);
  const samples = useMemo(() => catalog?.packs.find(pack => pack.id === packId)?.samples ?? [], [catalog, packId]);
  const categories = useMemo(() => [...new Set(samples.map(sample => sample.category))], [samples]);
  const entries = useMemo(() => {
    const q = query.trim().toLowerCase().replaceAll('♯', '#');
    return samples.filter(sample => (category === '全部' || sample.category === category) && (!q || `${sample.label} ${sample.file} ${noteName(sample.rootNote).replaceAll('♯', '#')}`.toLowerCase().includes(q)));
  }, [samples, category, query]);
  const selection = (sample: InstrumentSample): DrumSelection => ({ name: sample.file.split('/').at(-1)!, origin: { kind: 'drum', packId, file: sample.file, rootNote: sample.rootNote } });
  return <div className="instrument-sample-browser" data-testid="instrument-sample-browser">
    <div className="workshop-bank-choices" role="group" aria-label="乐器采样来源">{INSTRUMENT_SOURCES.map(pack => <button type="button" key={pack.id} disabled={disabled} aria-pressed={pack.id === packId} onClick={() => { setPackId(pack.id); setCategory('全部'); setQuery(''); }}><strong>{pack.name}</strong><span>CC0</span></button>)}</div>
    <div className="drum-library-tools"><label>奏法<AppSelect aria-label="乐器奏法" value={category} onChange={event => setCategory(event.target.value)}><option value="全部">全部</option>{categories.map(value => <option key={value} value={value}>{value}</option>)}</AppSelect></label>
      <input type="search" aria-label="搜索乐器采样" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索音名、奏法或文件名" />
    </div>
    {error ? <div className="workshop-error" role="alert">{error}<button onClick={() => { setError(''); setRetry(value => value + 1); }}>重试目录</button></div> : !catalog ? <p role="status"><Loader2 size={14} className="animate-spin" />正在读取乐器目录…</p> : <>
      <VirtualList key={`${packId}:${category}:${query}`} className="drum-library-list" items={entries} rowHeight={58} getKey={sample => sample.file} testId="instrument-sample-list" renderRow={sample => <div className="drum-sample-row" data-instrument-file={sample.file}>
        <button type="button" disabled={disabled} aria-label={`试听乐器 ${sample.file}`} onClick={() => onPreview(selection(sample))}><Play size={14} /></button>
        <div title={sample.file}><strong>{sample.label} · {noteName(sample.rootNote)}</strong><span>{sample.file.split('/').at(-1)} · {sample.duration.toFixed(2)} s{sample.velocity ? ` · V${sample.velocity}` : ''}{sample.roundRobin ? ` · R${sample.roundRobin}` : ''}</span></div>
        <button type="button" disabled={disabled} className="drum-edit" title="载入编辑" aria-label={`编辑乐器 ${sample.file}`} onClick={() => onEdit(selection(sample))}><SlidersHorizontal size={14} /></button>
      </div>} />
      {entries.length === 0 && <p className="drum-empty">没有匹配的采样，换个奏法、音名或关键词。</p>}
    </>}
  </div>;
}
