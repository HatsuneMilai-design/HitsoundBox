import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Plus, RefreshCw, Sparkles } from 'lucide-react';
import {
  Button,
  ErrorBanner,
  Input,
  LoadingSpinner,
  SurfaceCard,
} from '../../components/ui';
import { formatTime } from '../core/formatTime';
import {
  bpmFromBeatLength,
  buildRedLineSyncPlan,
  buildTimingPointUpdate,
  clampBpm,
  hasRedLineBoundaryConflict,
  type TimingLinkedObjectLike,
  type TimingObjectTimeChange,
  type TimingPointRowLike,
} from './timingPanelModel';
import { convertAudioResultToMapTime } from './timingAnalyzer';
import { TimingAnalyzerClient } from './timingAnalyzerClient';
import type {
  AnalyzerAudioBufferLike,
  TimingAnalysisResult,
} from './timingAnalyzerTypes';

export interface TimingAnalyzerPanelProps {
  visible: boolean;
  rows: readonly TimingPointRowLike[];
  hitObjects?: readonly TimingLinkedObjectLike[];
  selectedRedRow: TimingPointRowLike | null;
  multiRedSelected?: boolean;
  getAudioBuffer?: () => AnalyzerAudioBufferLike | null;
  audioGeneration?: number;
  audioOffsetMs?: number;
  readOnly?: boolean;
  onAddRedTiming: (
    timeMs: number,
    bpm: number,
    preserveSv: boolean,
  ) => TimingPointRowLike | null | void;
  onUpdateRedTiming: (
    updates: readonly { before: TimingPointRowLike; after: TimingPointRowLike }[],
    label: string,
    objectChanges?: readonly TimingObjectTimeChange[],
  ) => void;
}

function formatBpm3(bpm: number): string {
  return bpm.toFixed(3);
}

interface PlainApplyRecord {
  before: TimingPointRowLike;
  after: TimingPointRowLike;
  origSliderEnds: Map<string, number>;
}

function matchesPlainApply(row: TimingPointRowLike, prev: PlainApplyRecord): boolean {
  if (row.id !== undefined && prev.after.id !== undefined) {
    return (
      row.id === prev.after.id &&
      row.time === prev.after.time &&
      Math.abs(row.beatLength - prev.after.beatLength) <= 1e-6
    );
  }
  if (row.id !== undefined || prev.after.id !== undefined) return false;
  return row.time === prev.after.time && Math.abs(row.beatLength - prev.after.beatLength) <= 1e-6;
}

export function TimingAnalyzerPanel({
  visible,
  rows,
  hitObjects = [],
  selectedRedRow,
  multiRedSelected = false,
  getAudioBuffer,
  audioGeneration = 0,
  audioOffsetMs = 0,
  readOnly = false,
  onAddRedTiming,
  onUpdateRedTiming,
}: TimingAnalyzerPanelProps) {
  const redRows = useMemo(
    () => rows.filter((r) => r.uninherited).sort((a, b) => a.time - b.time),
    [rows],
  );
  const firstRedRow = redRows[0] ?? null;
  const isNonFirstRedSelected =
    selectedRedRow !== null && firstRedRow !== null && selectedRedRow !== firstRedRow;
  const isBlockedByRedSelection = isNonFirstRedSelected || multiRedSelected;
  const targetRedRow = isNonFirstRedSelected ? selectedRedRow : firstRedRow;
  const targetRowStillValid = targetRedRow !== null && rows.includes(targetRedRow);

  const [bpmInput, setBpmInput] = useState('');
  const [offsetInput, setOffsetInput] = useState('');
  const [detectedExactBpm, setDetectedExactBpm] = useState<number | null>(null);

  const [analyzing, setAnalyzing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [stageText, setStageText] = useState('准备分析...');
  const [result, setResult] = useState<TimingAnalysisResult | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [actionHint, setActionHint] = useState<string | null>(null);

  const clientRef = useRef<TimingAnalyzerClient | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const runSeqRef = useRef(0);
  const audioOffsetRef = useRef(audioOffsetMs);
  const resultAudioOffsetRef = useRef(audioOffsetMs);
  const offsetManuallyEditedRef = useRef(false);
  const lastPlainApplyRef = useRef<PlainApplyRecord | null>(null);

  useEffect(() => {
    audioOffsetRef.current = audioOffsetMs;
  }, [audioOffsetMs]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      clientRef.current?.dispose();
      clientRef.current = null;
    };
  }, []);

  const [trackedAudioGen, setTrackedAudioGen] = useState(audioGeneration);
  if (trackedAudioGen !== audioGeneration) {
    setTrackedAudioGen(audioGeneration);
    setAnalyzing(false);
    setProgress(0);
    setResult(null);
    setBpmInput('');
    setOffsetInput('');
    setDetectedExactBpm(null);
    setErrorText(null);
    setActionHint(null);
  }

  // 音轨变化时取消进行中的分析并清理状态。
  useEffect(() => {
    runSeqRef.current++;
    abortRef.current?.abort();
    abortRef.current = null;
    clientRef.current?.cancel();
    lastPlainApplyRef.current = null;
    offsetManuallyEditedRef.current = false;
    resultAudioOffsetRef.current = audioOffsetRef.current;
  }, [audioGeneration]);

  // 全局 audioOffsetMs 变化时，同步换算已有测速结果与未手改的 Offset 输入框。
  useEffect(() => {
    if (!result || result.status === 'insufficient') return;
    const delta = audioOffsetMs - resultAudioOffsetRef.current;
    if (delta === 0) return;
    const converted = convertAudioResultToMapTime(result, delta);
    resultAudioOffsetRef.current = audioOffsetMs;
    setResult(converted);
    if (!offsetManuallyEditedRef.current && converted.suggestedOffsetMs !== null) {
      setOffsetInput(String(Math.round(converted.suggestedOffsetMs)));
      lastPlainApplyRef.current = null;
    }
  }, [audioOffsetMs, result]);

  const audioBuffer = getAudioBuffer?.() ?? null;
  const hasAudio = audioBuffer !== null && audioBuffer.duration > 0;

  const warnings = useMemo(() => {
    if (!result || result.status === 'insufficient') return [];
    const list = [...result.warnings];
    if (result.status === 'approximate' && list.length === 0) {
      list.push('有效节拍较少或抖动较大，仅供粗估');
    }
    if (result.segments.some((s) => s.kind === 'section')) {
      list.push('检测到音频可能存在变速或分段偏移，整曲测速仅供参考');
    }
    return list;
  }, [result]);

  const runAnalysis = async () => {
    const buffer = getAudioBuffer?.() ?? null;
    if (!buffer || buffer.duration <= 0) {
      setErrorText('请先加载谱面音频后再开始测 BPM。');
      return;
    }

    const seq = ++runSeqRef.current;
    const startedAudioOffset = audioOffsetRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    if (!clientRef.current) clientRef.current = new TimingAnalyzerClient();
    const client = clientRef.current;

    setAnalyzing(true);
    setErrorText(null);
    setActionHint(null);
    setProgress(0);
    setStageText('正在测算 BPM 与 Offset...');

    try {
      const res = await client.analyze(buffer, `gen-${audioGeneration}`, {
        mode: 'auto',
        audioOffsetMs: startedAudioOffset,
        signal: controller.signal,
        onProgress: (p: number, stage: string) => {
          if (seq !== runSeqRef.current) return;
          setProgress(p);
          setStageText(stage);
        },
      });

      if (seq !== runSeqRef.current || controller.signal.aborted) return;
      offsetManuallyEditedRef.current = false;
      lastPlainApplyRef.current = null;
      const latestAudioOffset = audioOffsetRef.current;
      const adjusted =
        latestAudioOffset !== startedAudioOffset
          ? convertAudioResultToMapTime(res, latestAudioOffset - startedAudioOffset)
          : res;
      resultAudioOffsetRef.current = latestAudioOffset;
      setResult(adjusted);
      setProgress(1);
      if (adjusted.status !== 'insufficient') {
        const detectedBpm = adjusted.bpm ?? adjusted.approximateBpm;
        const detectedOffset = adjusted.suggestedOffsetMs;
        setDetectedExactBpm(detectedBpm);
        setBpmInput(detectedBpm !== null ? formatBpm3(detectedBpm) : '');
        setOffsetInput(detectedOffset !== null ? String(Math.round(detectedOffset)) : '');
      }
    } catch (err) {
      if (seq !== runSeqRef.current || controller.signal.aborted) return;
      setErrorText(err instanceof Error ? err.message : '音频测速分析失败');
    } finally {
      if (seq === runSeqRef.current) {
        setAnalyzing(false);
      }
    }
  };

  const parsedBpm = Number(bpmInput);
  const parsedOffset = Number(offsetInput);
  const hasValidInputs =
    bpmInput.trim() !== '' &&
    offsetInput.trim() !== '' &&
    Number.isFinite(parsedBpm) &&
    parsedBpm >= 1 &&
    parsedBpm <= 10000 &&
    Number.isFinite(parsedOffset);

  const effectiveBpm = hasValidInputs
    ? detectedExactBpm !== null && bpmInput.trim() === formatBpm3(detectedExactBpm)
      ? detectedExactBpm
      : clampBpm(parsedBpm)
    : null;
  const roundedOffset = hasValidInputs ? Math.round(parsedOffset) : 0;

  const handleApplyToCurrentRed = (syncLinked: boolean) => {
    if (readOnly) {
      setActionHint('当前处于只读状态，禁止写入时间点。');
      return;
    }
    if (multiRedSelected) {
      setActionHint('当前多选了包含红线的时间点，请取消多选或仅选中首条红线后再应用。');
      return;
    }
    if (isNonFirstRedSelected) {
      setActionHint('整曲测速仅建议用于首条红线，请先取消选中或切回首条红线后再应用。');
      return;
    }
    if (!hasValidInputs || effectiveBpm === null) {
      setActionHint('请输入有效的 BPM（1 – 10000）与 Offset。');
      return;
    }
    if (!targetRedRow || !rows.includes(targetRedRow)) {
      setActionHint('目标红线已变更或不存在。');
      return;
    }
    const upd = buildTimingPointUpdate(targetRedRow, {
      time: roundedOffset,
      bpm: effectiveBpm,
    });
    const prevPlain = lastPlainApplyRef.current;
    const matchedPrevPlain = prevPlain !== null && matchesPlainApply(targetRedRow, prevPlain);
    if (syncLinked) {
      const baseRows = matchedPrevPlain ? rows.map((r) => (r === targetRedRow ? prevPlain.before : r)) : rows;
      const baseBefore = matchedPrevPlain ? prevPlain.before : (upd?.before ?? targetRedRow);
      const baseAfter = upd?.after ?? targetRedRow;
      if (!upd && !matchedPrevPlain) {
        setActionHint('当前红线与输入数值一致，无需修改。');
        return;
      }
      const baseObjects = matchedPrevPlain
        ? hitObjects.map((obj) =>
            obj.kind === 'slider' && prevPlain.origSliderEnds.has(obj.id)
              ? { ...obj, endTime: prevPlain.origSliderEnds.get(obj.id) }
              : obj,
          )
        : hitObjects;
      const plan = buildRedLineSyncPlan(baseRows, baseObjects, baseBefore, baseAfter);
      if (plan.hasBoundaryCrossing) {
        setActionHint(`同步会导致 ${plan.crossedCount} 项越界、负时间或红线重叠。请仅更新当前红线，或先调整相邻红线。`);
        return;
      }
      lastPlainApplyRef.current = null;
      const timingUpdates = upd ? [upd, ...plan.greenUpdates] : plan.greenUpdates;
      if (timingUpdates.length === 0 && plan.objectChanges.length === 0) {
        setActionHint('当前红线与输入数值一致，且没有需要同步的绿线或物件。');
        return;
      }
      onUpdateRedTiming(
        timingUpdates,
        '应用测速结果',
        plan.objectChanges.length > 0 ? plan.objectChanges : undefined,
      );
      setActionHint(
        upd
          ? `已应用到红线并对齐时间轴：${formatBpm3(effectiveBpm)} BPM @ ${roundedOffset}ms`
          : `已对齐绿线和物件：${formatBpm3(effectiveBpm)} BPM @ ${roundedOffset}ms`,
      );
      return;
    }
    if (!upd) {
      setActionHint('当前红线与输入数值一致，无需修改。');
      return;
    }
    if (hasRedLineBoundaryConflict(rows, targetRedRow, roundedOffset)) {
      setActionHint('目标 Offset 会跨越或重叠相邻红线，请先调整相邻红线。');
      return;
    }
    if (matchedPrevPlain && prevPlain) {
      lastPlainApplyRef.current = {
        before: prevPlain.before,
        after: upd.after,
        origSliderEnds: prevPlain.origSliderEnds,
      };
    } else {
      const origSliderEnds = new Map<string, number>();
      for (const obj of hitObjects) {
        if (obj.kind === 'slider' && typeof obj.endTime === 'number' && Number.isFinite(obj.endTime)) {
          origSliderEnds.set(obj.id, obj.endTime);
        }
      }
      lastPlainApplyRef.current = { before: upd.before, after: upd.after, origSliderEnds };
    }
    onUpdateRedTiming([upd], '应用测速结果');
    setActionHint(`已应用到当前红线：${formatBpm3(effectiveBpm)} BPM @ ${roundedOffset}ms`);
  };

  const handleCreateNewRed = () => {
    if (readOnly) {
      setActionHint('当前处于只读状态，禁止写入时间点。');
      return;
    }
    if (!hasValidInputs || effectiveBpm === null) {
      setActionHint('请输入有效的 BPM（1 – 10000）与 Offset。');
      return;
    }
    const created = onAddRedTiming(roundedOffset, effectiveBpm, false);
    if (created) {
      setActionHint(`已新建红线：${formatBpm3(effectiveBpm)} BPM @ ${roundedOffset}ms`);
    }
  };

  if (!visible) return null;

  return (
    <div
      className="osu-scroll flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3 text-xs"
      data-testid="timing-analyzer-panel"
    >
      <SurfaceCard
        disableMotion
        className="flex flex-col gap-2.5 rounded-lg border border-[#262238] bg-[#151325] p-3"
      >
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-medium text-zinc-100">自动测速</div>
            <div className="truncate text-[11px] text-zinc-500">
              {!hasAudio
                ? '尚未加载音频'
                : targetRowStillValid && targetRedRow
                  ? `目标红线 ${formatTime(targetRedRow.time)} · ${Number(bpmFromBeatLength(targetRedRow.beatLength).toFixed(2))} BPM`
                  : '谱面暂无红线，将新建红线'}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              disabled={!hasAudio || analyzing}
              onClick={() => void runAnalysis()}
              className="h-7 bg-[#ff66ab] px-3 text-xs font-medium text-white hover:bg-[#ff66ab]/90"
              data-testid="ta-run-btn"
            >
              {analyzing ? (
                <>
                  <RefreshCw size={12} className="animate-spin" aria-hidden="true" />
                  分析中 {Math.round(progress * 100)}%
                </>
              ) : (
                <>
                  <Sparkles size={12} aria-hidden="true" />
                  开始测 BPM
                </>
              )}
            </Button>
            {analyzing && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 border-[#2b2842] bg-[#1b192e] px-2.5 text-[11px]"
                onClick={() => {
                  runSeqRef.current++;
                  abortRef.current?.abort();
                  clientRef.current?.cancel();
                  setAnalyzing(false);
                }}
                data-testid="ta-cancel-btn"
              >
                取消
              </Button>
            )}
          </div>
        </div>

        {analyzing && (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between text-[11px] text-zinc-400" data-testid="ta-progress">
              <LoadingSpinner size={13} label={stageText} />
              <span className="tabular-nums">{Math.round(progress * 100)}%</span>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-[#2b2842]">
              <div
                className="h-full rounded-full bg-[#ff66ab] transition-all duration-150"
                style={{ width: `${Math.min(100, Math.max(0, Math.round(progress * 100)))}%` }}
              />
            </div>
          </div>
        )}
      </SurfaceCard>

      {errorText && (
        <ErrorBanner message={errorText} data-testid="ta-error" />
      )}

      {!hasAudio ? (
        <div
          className="flex items-center gap-2 px-1 text-[11px] text-zinc-500"
          data-testid="ta-no-audio"
        >
          <Activity size={13} className="shrink-0" aria-hidden="true" />
          <span>导入 .osz 或音频文件后，即可一键测算 BPM 与 Offset。</span>
        </div>
      ) : !result && !analyzing ? (
        <div
          className="flex items-center gap-2 px-1 text-[11px] text-zinc-500"
          data-testid="ta-idle"
        >
          <Activity size={13} className="shrink-0" aria-hidden="true" />
          <span>点击上方按钮自动测算音频的 BPM 与 Offset。</span>
        </div>
      ) : result ? (
        result.status === 'insufficient' ? (
          <ErrorBanner
            message={result.reason || '音频过短、静音或缺乏稳定节拍，无法测定可靠 Timing。'}
            data-testid="ta-insufficient"
          />
        ) : (
          <SurfaceCard
            disableMotion
            className="flex flex-col gap-3 rounded-lg border border-[#262238] bg-[#151325] p-3"
            data-testid="ta-result-card"
          >
            <div className="grid grid-cols-2 gap-2.5">
              <label className="flex flex-col gap-0.5 rounded-md border border-[#2b2842] bg-[#12101e] px-3 py-2 focus-within:border-[#ff66ab]/70">
                <span className="text-[10px] text-zinc-500">BPM</span>
                <Input
                  type="number"
                  step="0.001"
                  min={1}
                  max={10000}
                  value={bpmInput}
                  onChange={(e) => {
                    setBpmInput(e.target.value);
                    setActionHint(null);
                  }}
                  className="h-8 border-0 bg-transparent px-0 font-mono text-lg font-semibold tabular-nums text-[#ffb3d1] shadow-none focus-visible:ring-0"
                  data-testid="ta-result-bpm"
                />
              </label>
              <label className="flex flex-col gap-0.5 rounded-md border border-[#2b2842] bg-[#12101e] px-3 py-2 focus-within:border-[#ff66ab]/70">
                <span className="text-[10px] text-zinc-500">Offset (ms)</span>
                <Input
                  type="number"
                  step="1"
                  value={offsetInput}
                  onChange={(e) => {
                    offsetManuallyEditedRef.current = true;
                    setOffsetInput(e.target.value);
                    setActionHint(null);
                  }}
                  className="h-8 border-0 bg-transparent px-0 font-mono text-lg font-semibold tabular-nums text-zinc-100 shadow-none focus-visible:ring-0"
                  data-testid="ta-result-offset"
                />
              </label>
            </div>

            {warnings.length > 0 && (
              <div
                className="rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-200"
                data-testid="ta-warning"
              >
                {warnings.join('；')}
              </div>
            )}

            {isBlockedByRedSelection && (
              <ErrorBanner
                message={
                  multiRedSelected
                    ? '当前多选了包含红线的时间点，请取消多选或仅选中首条红线后再应用。'
                    : '整曲测速仅建议用于首条红线，当前选中了后续红线，请先取消选中或切回首条红线后再应用。'
                }
                data-testid="ta-non-first-red-notice"
              />
            )}

            {readOnly && (
              <ErrorBanner
                message="当前处于协作只读状态，禁止写入时间点。"
                data-testid="ta-readonly-notice"
              />
            )}

            {targetRowStillValid ? (
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={readOnly || !hasValidInputs || isBlockedByRedSelection}
                  onClick={() => handleApplyToCurrentRed(false)}
                  className="h-7 flex-1 border-[#2b2842] bg-[#1b192e] text-[11px]"
                  data-testid="ta-apply-update"
                >
                  应用到当前红线
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={readOnly || !hasValidInputs || isBlockedByRedSelection}
                  onClick={() => handleApplyToCurrentRed(true)}
                  className="h-7 flex-1 bg-[#ff66ab] text-[11px] font-medium text-white hover:bg-[#ff66ab]/90"
                  data-testid="ta-apply-update-sync"
                >
                  应用并对齐绿线和物件
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={readOnly || !hasValidInputs}
                onClick={handleCreateNewRed}
                className="h-7 w-full bg-[#ff66ab] text-[11px] font-medium text-white hover:bg-[#ff66ab]/90"
                data-testid="ta-apply-create"
              >
                <Plus size={12} aria-hidden="true" />
                新建红线
              </Button>
            )}

            {actionHint && (
              <div className="text-[11px] text-zinc-400" data-testid="ta-action-hint">
                {actionHint}
              </div>
            )}
          </SurfaceCard>
        )
      ) : null}
    </div>
  );
}
