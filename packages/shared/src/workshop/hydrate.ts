import { decodeSample } from './render';
import { newHistory } from './model';
import { parseWorkspaceDraft, type WorkspaceDraft } from './storage';
import { MAX_WORKSPACE_DECODED_BYTES, validateWorkspace, type RuntimeTrack, type WorkspaceState } from './workspace';

/** Prepare every original before replacing a workspace; shared sources are decoded only once. */
export async function hydrateWorkspace(draft: WorkspaceDraft, context: BaseAudioContext, options: {
  signal?: AbortSignal;
  assertCurrent?(): void;
  onDecodeError?(error: unknown): void;
} = {}): Promise<WorkspaceState> {
  const check = () => { options.signal?.throwIfAborted(); options.assertCurrent?.(); };
  check(); const clean = parseWorkspaceDraft(draft), decoded = new Map<Blob, AudioBuffer | null>();
  const tracks: RuntimeTrack[] = []; let decodedBytes = 0;
  for (const entry of clean.tracks) {
    check(); let buffer: AudioBuffer | null = null;
    if (entry.sample) {
      if (decoded.has(entry.sample.blob)) buffer = decoded.get(entry.sample.blob)!;
      else {
        try {
          buffer = await decodeSample(context, entry.sample.blob, entry.sample.origin ? 30 : 15); check();
          const bytes = buffer.length * buffer.numberOfChannels * 4;
          if (decodedBytes + bytes > MAX_WORKSPACE_DECODED_BYTES) throw new Error('组合解码音频超过 128 MiB，请减少素材或裁短原始文件');
          decodedBytes += bytes;
        } catch (error) {
          check(); if (!options.onDecodeError) throw error;
          buffer = null; options.onDecodeError(error);
        }
        decoded.set(entry.sample.blob, buffer);
      }
    }
    tracks.push({ id: entry.id, sample: entry.sample, note: entry.note, included: entry.included, history: newHistory(entry.patch), buffer });
  }
  check(); const state: WorkspaceState = { ...clean, tracks }; validateWorkspace(state); return state;
}
