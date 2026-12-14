import { useEffect, useMemo, useState } from 'react';
import { Loader2, Play, SlidersHorizontal } from 'lucide-react';
import { VirtualList } from '../editor/VirtualList';
import { DRUM_SOURCES, type DrumPackId, type SampleOrigin } from './drumSources';
import { loadDrumCatalog, MIC_NAMES, type DrumCatalog } from './drumCatalog';
import { AppSelect } from '../components/ui/app-select';

export interface DrumSelection { name: string; origin: Extract<SampleOrigin, { kind: 'drum' }> }
export function DrumSampleBrowser({ disabled, onEdit, onPreview }: { disabled: boolean; onEdit: (sample: DrumSelection) => void; onPreview: (sample: DrumSelection) => void }) {
  const [catalog, setCatalog] = useState<DrumCatalog | null>(null), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const [packId, setPackId] = useState<DrumPackId>('black-pearl'), [category, setCategory] = useState('军鼓'), [mic, setMic] = useState('snare_mic'), [query, setQuery] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void loadDrumCatalog(controller.signal).then(value => { if (!controller.signal.aborted) { setCatalog(value); setError(''); } }, e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '目录加载失败'); });
    return () => controller.abort();
  }, [retry]);
  const samples = useMemo(() => catalog?.packs.find(item => item.id === packId)?.samples ?? [], [catalog, packId]);
  const categories = useMemo(() => [...new Set(samples.map(sample => sample.category))], [samples]);
  const entries = useMemo(() => {
    const q = query.trim().toLowerCase();
    return samples.filter(sample => (category === '全部' || sample.category === category) && (packId !== 'gogodze' || mic === '全部' || sample.mic === mic) && (!q || `${sample.label} ${sample.file}`.toLowerCase().includes(q)));
  }, [samples, category, packId, mic, query]);
  const selection = (file: string, name: string): DrumSelection => ({ name, origin: { kind: 'drum', packId, file } });
  return <div className="drum-sample-browser" data-testid="drum-sample-browser">
    <div className="workshop-bank-choices" role="group" aria-label="真实鼓组来源">{DRUM_SOURCES.map(pack => <button type="button" key={pack.id} disabled={disabled} aria-pressed={pack.id === packId} onClick={() => { setPackId(pack.id); setCategory('军鼓'); setMic('snare_mic'); setQuery(''); }}><strong>{pack.name}</strong></button>)}</div>
    <div className="drum-library-tools"><label>鼓件<AppSelect aria-label="鼓组声部" value={category} onChange={event => { setCategory(event.target.value); if (event.target.value !== '全部') setMic(event.target.value === '底鼓' ? 'kick_mic' : event.target.value === '军鼓' ? 'snare_mic' : 'oh_mic'); }}><option value="全部">全部</option>{categories.map(value => <option key={value} value={value}>{value}</option>)}</AppSelect></label>
      {packId === 'gogodze' && <label>录音视角<AppSelect aria-label="鼓组麦克风" value={mic} onChange={event => setMic(event.target.value)}><option value="全部">全部</option>{Object.entries(MIC_NAMES).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</AppSelect></label>}
      <input type="search" aria-label="搜索鼓组音效" value={query} onChange={event => setQuery(event.target.value)} placeholder="搜索鼓件或文件名" />
    </div>
    {error ? <div className="workshop-error" role="alert">{error}<button onClick={() => setRetry(value => value + 1)}>重试目录</button></div> : !catalog ? <p role="status"><Loader2 size={14} className="animate-spin" />正在读取鼓组目录…</p> : <>
      <VirtualList className="drum-library-list" items={entries} rowHeight={58} getKey={sample => sample.file} testId="drum-sample-list" renderRow={sample => <div className="drum-sample-row" data-drum-file={sample.file}>
        <button type="button" disabled={disabled} aria-label={`试听鼓组 ${sample.file}`} onClick={() => onPreview(selection(sample.file, sample.file.split('/').at(-1)!))}><Play size={14} /></button>
        <div title={sample.file}><strong>{sample.label}</strong><span>{sample.file.split('/').at(-1)} · {sample.duration.toFixed(2)} s{sample.velocity ? ` · V${sample.velocity}` : ''}{sample.roundRobin ? ` · R${sample.roundRobin}` : ''}</span></div>
        <button type="button" disabled={disabled} className="drum-edit" title="载入编辑" aria-label={`编辑鼓组 ${sample.file}`} onClick={() => onEdit(selection(sample.file, sample.file.split('/').at(-1)!))}><SlidersHorizontal size={14} /></button>
      </div>} />
      {entries.length === 0 && <p className="drum-empty">没有匹配的音效，换个鼓件、麦克风或关键词。</p>}
    </>}
  </div>;
}
