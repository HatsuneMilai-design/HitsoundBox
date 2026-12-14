import { SoundLibraryPanel } from '@/editor/SoundLibraryPanel';
import type { SoundEntry } from '@/types';
const EMPTY_COUNTS = new Map<string, number>();
const noop = () => {};
export function WorkshopLibrary({ onLibraryEdit, onLibraryPreview, focusRequest }: {
  onLibraryEdit: (entry: SoundEntry) => void; onLibraryPreview: (entry: SoundEntry) => void;
  focusRequest: { query: string; ts: number; focus?: boolean } | null;
}) {
  return <section className="workshop-library workshop-panel" aria-labelledby="workshop-library-title" data-testid="workshop-library">
    <div className="workshop-panel-title"><h2 id="workshop-library-title">素材库</h2></div>
    <div className="workshop-site-library"><SoundLibraryPanel selectionCount={0} boundCounts={EMPTY_COUNTS} rebindTarget={null} onCancelRebind={noop} focusRequest={focusRequest} onAudition={onLibraryPreview} onBind={noop} onEdit={onLibraryEdit} /></div>
  </section>;
}
