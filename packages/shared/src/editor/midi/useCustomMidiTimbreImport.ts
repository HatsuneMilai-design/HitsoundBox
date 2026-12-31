import { useCallback, useLayoutEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { entryKeyUrl } from '../../lib/api';
import { decodeAudioDataWithFallback } from '../../lib/audio/wavFallback';
import { getAudioBlob } from '../../lib/audioCache';
import {
  CUSTOM_MIDI_MAX_BYTES,
  beginCustomTimbreImport,
  detectRootNoteFromAudioBuffer,
  isSupportedCustomAudioFile,
  stripAudioExtension,
} from './customTimbre';
import type { CustomTimbreDropTarget, CustomTimbreImportPayload } from './MidiPianoRoll';
import { importCustomMidiSample, midiTrackKey, pruneUnreferencedCustomMidiSamples } from './midiStore';
import {
  MAX_CUSTOM_SAMPLE_NAME_LEN,
  MAX_SYNTH_CHANNELS,
  addCustomSynthChannel,
  createCustomSampleId,
  midiNoteName,
  resolveMidiChannels,
  setSynthChannelCustomSample,
  type MidiCustomSample,
  type MidiTrack,
} from './midiTrack';

export interface CustomMidiTimbreSamplerLike {
  readonly audioContext: unknown;
  invalidateCustomSample(id: string): void;
  preloadCustomSample(sample: MidiCustomSample): Promise<unknown>;
  audition(
    note: number,
    velocity: number,
    channelId: string | null,
    customSample: MidiCustomSample,
  ): { release(): void };
}

export interface UseCustomMidiTimbreImportParams {
  midiKey: string | null;
  midiLoading: boolean;
  midiSampler: CustomMidiTimbreSamplerLike;
  projectIdRef: MutableRefObject<string | null>;
  difficultySetRef: MutableRefObject<{ currentId: string } | null>;
  midiTrackRef: MutableRefObject<MidiTrack>;
  setMidiTrack: Dispatch<SetStateAction<MidiTrack>>;
}

export function useCustomMidiTimbreImport({
  midiKey,
  midiLoading,
  midiSampler,
  projectIdRef,
  difficultySetRef,
  midiTrackRef,
  setMidiTrack,
}: UseCustomMidiTimbreImportParams) {
  const [importingCustomMidiTimbre, setImportingCustomMidiTimbre] = useState(false);
  const customImportLock = useRef({ busy: false, serial: 0 });

  useLayoutEffect(() => {
    const lock = customImportLock.current;
    return () => {
      lock.serial++;
      if (lock.busy) {
        lock.busy = false;
        setImportingCustomMidiTimbre(false);
      }
    };
  }, [midiKey]);

  const handleImportCustomMidiTimbre = useCallback(
    async (target: CustomTimbreDropTarget, payload: CustomTimbreImportPayload) => {
      if (midiLoading || midiKey !== midiTrackKey(projectIdRef.current ?? 'scratch', difficultySetRef.current?.currentId ?? 'main')) return;
      const channelsNow = resolveMidiChannels(midiTrackRef.current);
      if (target.mode === 'add' && channelsNow.length >= MAX_SYNTH_CHANNELS) {
        toast.info(`最多支持 ${MAX_SYNTH_CHANNELS} 个合成器，请拖到左侧已有合成器卡片上替换音色`);
        return;
      }
      const channelId = target.mode === 'replace' ? target.channelId : null;
      const request = beginCustomTimbreImport(customImportLock.current, channelId, () => ({
        projectId: projectIdRef.current,
        midiKey: midiTrackKey(projectIdRef.current ?? 'scratch', difficultySetRef.current?.currentId ?? 'main'),
        channelIds: resolveMidiChannels(midiTrackRef.current).map(ch => ch.id),
      }));
      if (!request) return;
      setImportingCustomMidiTimbre(true);
      let claim: Awaited<ReturnType<typeof importCustomMidiSample>> | undefined;
      let applied = false;
      try {
        let bytes: Uint8Array;
        let mime = 'audio/wav';
        let rawName: string;
        let source: 'library' | 'local';
        let entryKeyValue: string | undefined;

        if (payload.kind === 'library') {
          const url = entryKeyUrl(payload.entryKey);
          if (!url) throw new Error('无法解析音效库地址');
          const blob = await getAudioBlob(url, { maxBytes: CUSTOM_MIDI_MAX_BYTES });
          if (!request.owns()) return;
          const ab = await blob.arrayBuffer();
          if (!request.owns()) return;
          if (ab.byteLength <= 0) throw new Error('音效文件内容为空');
          if (ab.byteLength > CUSTOM_MIDI_MAX_BYTES) throw new Error('音效文件不能超过 20 MiB');
          bytes = new Uint8Array(ab);
          mime = blob.type || mime;
          rawName = payload.name;
          source = 'library';
          entryKeyValue = payload.entryKey;
        } else {
          const check = isSupportedCustomAudioFile(payload.file);
          if (!check.ok) throw new Error(check.reason);
          const ab = await payload.file.arrayBuffer();
          if (!request.owns()) return;
          if (ab.byteLength <= 0) throw new Error('音频文件内容为空');
          if (ab.byteLength > CUSTOM_MIDI_MAX_BYTES) throw new Error('音频文件不能超过 20 MiB');
          bytes = new Uint8Array(ab);
          mime = payload.file.type || mime;
          rawName = payload.file.name;
          source = 'local';
        }

        const decoded = await decodeAudioDataWithFallback(
          midiSampler.audioContext as unknown as AudioContext,
          bytes.slice().buffer,
          { allowSilentEmpty: false },
        );
        if (!request.owns()) return;
        const { rootNote, detectedPitch } = detectRootNoteFromAudioBuffer(decoded);
        const cleanName = stripAudioExtension(rawName).slice(0, MAX_CUSTOM_SAMPLE_NAME_LEN);
        claim = await importCustomMidiSample({ id: createCustomSampleId(), bytes, mime, name: cleanName }, new Set());
        if (!request.owns()) return;
        const { id } = claim;
        midiSampler.invalidateCustomSample(id);

        const customSample: MidiCustomSample = {
          id,
          name: cleanName,
          source,
          ...(entryKeyValue ? { entryKey: entryKeyValue } : {}),
          rootNote,
          detectedPitch,
          mime,
        };

        setMidiTrack((prev) => {
          const channels = resolveMidiChannels(prev);
          if (channelId !== null) {
            if (!channels.some(ch => ch.id === channelId)) return prev;
            applied = true;
            return setSynthChannelCustomSample(prev, channelId, customSample);
          }
          if (channels.length >= MAX_SYNTH_CHANNELS) return prev;
          applied = true;
          return addCustomSynthChannel(prev, customSample);
        });
        if (!applied) return;

        const rootLabel = midiNoteName(rootNote);
        toast.success(
          target.mode === 'replace'
            ? `已替换为自定义音色「${cleanName}」`
            : `已添加自定义音色「${cleanName}」`,
          {
            description:
              detectedPitch !== null
                ? `自动识别基准音高 ${rootLabel}，可在顶部「根音」微调`
                : `未检出明显音高，默认按 ${rootLabel} 移调，可在顶部「根音」校准`,
          },
        );

        await midiSampler.preloadCustomSample(customSample);
        if (!request.owns()) return;
        const voice = midiSampler.audition(rootNote, 0.8, channelId, customSample);
        window.setTimeout(() => voice.release(), 220);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (request.owns()) toast.error('导入自定义 MIDI 音色失败', { description: msg });
      } finally {
        claim?.release();
        if (claim?.created && !applied) void pruneUnreferencedCustomMidiSamples(undefined, new Set([claim.id]));
        if (request.finish()) setImportingCustomMidiTimbre(false);
      }
    },
    [difficultySetRef, midiKey, midiLoading, midiSampler, midiTrackRef, projectIdRef, setMidiTrack],
  );

  return { importingCustomMidiTimbre, handleImportCustomMidiTimbre };
}
