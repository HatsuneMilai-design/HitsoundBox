import { useEffect, useLayoutEffect, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { emitMascotSoundEvent } from '../lib/mascotEditorBridge';
import type { EditorBeatmap } from './beatmap/editorBeatmap';
import type { HitObject, HitSample, HitSoundFlags, SampleSetName, Slider } from './beatmap/types';
import { saveFeaturePrefs, type EditorFeaturePrefs } from './featurePrefs';
import type { EditorCommand } from './history/commands';
import type { EditorHistory } from './history/history';
import { buildPasteHitSoundCommands, copyHitSoundFrom, type HitSoundClipboard } from './hitsound/hitsoundClipboard';
import { clampPartFocus, cyclePartFocus, resolveBodyEditTarget, resolveNodeEditTarget, type PartFocus } from './hitsound/nodeFocus';
import {
  quickHitsoundFocus,
  resolveQuickHitsoundTargets,
  type QuickHitsoundGesture,
  type QuickHitsoundToggle,
} from './hitsound/quickHitsound';
import { applySampleIndex, type ApplySampleIndexResult } from './hitsound/sampleIndexOps';
import { formatSampleIndexLabel } from './hitsound/sampleIndexWheel';
import {
  applyBankAuto,
  applyBankScope,
  applyOpsAsTransaction,
  setAdditionOps,
  setBankAutoOps,
  setBankOps,
  setNodeFlagOps,
  setNodesBankAutoOps,
  setNodesBankOps,
  toggleAdditionTarget,
  toggleBodyWhistleOps,
  uniformSliderBankAutoOps,
  uniformSliderBankOps,
  uniformSliderFlagOps,
} from './hitsound/soundEditOps';
import type { EditorEditMode } from './input/tools';
import { defaultHitSample, defaultHitSound } from './objects/hitObject';
import type { EditorDerivedState } from './playfield/derivedState';
import { coincidentNodeIndices, partToNodeIndex, type PartHit } from './playfield/sliderParts';

export interface PlacementDefaultsState {
  hitSound: HitSoundFlags;
  hitSample: HitSample;
}

export interface QuickHitsoundPreviewArgs {
  beatmap: EditorBeatmap;
  derived: EditorDerivedState;
  selected: readonly HitObject[];
  focus: PartFocus | null;
  preset: PlacementDefaultsState;
  timeMs: number;
}

export interface UseHitsoundEditOpsParams<TPreviewSpecs> {
  beatmap: EditorBeatmap;
  derived: EditorDerivedState;
  history: EditorHistory;
  clock: { readonly currentTime: number };
  auditioner: {
    auditionPreviewSpecs(specs: TPreviewSpecs): void;
    stopUrl(): void;
  };
  buildQuickHitsoundPreviewSpecs: (args: QuickHitsoundPreviewArgs) => TPreviewSpecs;
  describeIndexApply: (r: ApplySampleIndexResult) => string;
  selectedObjects: () => HitObject[];
  focusedNodeIndicesForEdit: () => number[] | null;
  updatePartFocus: (updater: (cur: PartFocus | null) => PartFocus | null) => void;
  placementDefaultsRef: MutableRefObject<PlacementDefaultsState | null>;
  setPlacementDefaults: Dispatch<SetStateAction<PlacementDefaultsState | null>>;
  partFocusRef: MutableRefObject<PartFocus | null>;
  armedSampleIndexRef: MutableRefObject<number | null>;
  setArmedSampleIndexSync: (next: number | null) => void;
  hitsoundClipboardRef: MutableRefObject<HitSoundClipboard | null>;
  editModeRef: MutableRefObject<EditorEditMode>;
  featurePrefs: EditorFeaturePrefs;
  setFeaturePrefs: Dispatch<SetStateAction<EditorFeaturePrefs>>;
  quickHitsoundEnabledRef: MutableRefObject<boolean>;
  instantTimelineSeekRef: MutableRefObject<boolean>;
  quickHitsoundToggle: QuickHitsoundToggle;
  quickHitsoundRef: MutableRefObject<(g: QuickHitsoundGesture, source: 'playfield' | 'timeline') => void>;
  isQuickHitsoundActive: () => boolean;
  setNotice: (msg: string) => void;
  doPartHitRef?: MutableRefObject<(hit: PartHit, wasSoleSelected: boolean, source?: 'playfield' | 'timeline') => void>;
  formatMascotBankName?: (scope: 'normal' | 'addition', bank: SampleSetName | 'auto') => string;
}

export function useHitsoundEditOps<TPreviewSpecs>({
  beatmap,
  derived,
  history,
  clock,
  auditioner,
  buildQuickHitsoundPreviewSpecs,
  describeIndexApply,
  selectedObjects,
  focusedNodeIndicesForEdit,
  updatePartFocus,
  placementDefaultsRef,
  setPlacementDefaults,
  partFocusRef,
  armedSampleIndexRef,
  setArmedSampleIndexSync,
  hitsoundClipboardRef,
  editModeRef,
  featurePrefs,
  setFeaturePrefs,
  quickHitsoundEnabledRef,
  instantTimelineSeekRef,
  quickHitsoundToggle,
  quickHitsoundRef,
  isQuickHitsoundActive,
  setNotice,
  doPartHitRef,
  formatMascotBankName = (scope, bank) => `${scope}:${bank}`,
}: UseHitsoundEditOpsParams<TPreviewSpecs>) {
  const mutatePlacementDefaults = (
    mutate: (d: PlacementDefaultsState) => PlacementDefaultsState,
  ): PlacementDefaultsState => {
    const cur = placementDefaultsRef.current ?? { hitSound: defaultHitSound(), hitSample: defaultHitSample() };
    const next = mutate({ hitSound: { ...cur.hitSound }, hitSample: { ...cur.hitSample } });
    placementDefaultsRef.current = next;
    setPlacementDefaults(next);
    return next;
  };

  const auditionHitsoundEdit = () => {
    if (!isQuickHitsoundActive()) return;
    auditioner.auditionPreviewSpecs(buildQuickHitsoundPreviewSpecs({
      beatmap,
      derived,
      selected: selectedObjects(),
      focus: partFocusRef.current,
      preset: placementDefaultsRef.current ?? { hitSound: defaultHitSound(), hitSample: defaultHitSample() },
      timeMs: clock.currentTime,
    }));
  };

  function sliderNodeTimes(slider: Slider, nodeIndices: readonly number[]): number[] {
    const d = derived.objects.find((item) => item.object.id === slider.id);
    return nodeIndices.flatMap((i) => {
      if (i === 0) return [slider.time];
      if (!d) return [];
      return [i === slider.spanCount ? d.endTime : slider.time + i * d.spanDuration];
    });
  }

  const runHitsoundEditWithArmedIndex = (
    label: string,
    targets: readonly HitObject[],
    runPrimaryOps: () => void,
    nodeTimesByObjectId?: ReadonlyMap<string, readonly number[]>,
  ) => {
    const armed = armedSampleIndexRef.current;
    if (armed === null || targets.length === 0) {
      runPrimaryOps();
      return null;
    }
    history.begin(label);
    try {
      runPrimaryOps();
      const applyRes = applySampleIndex(history, beatmap, targets, armed, nodeTimesByObjectId);
      setArmedSampleIndexSync(null);
      const indexLabel = formatSampleIndexLabel(armed, beatmap.data.sampleGroupNames);
      setNotice(applyRes.inserted || applyRes.updated || applyRes.cleared
        ? `已写入备用音效序号 ${indexLabel}（${describeIndexApply(applyRes).slice(1)}）`
        : `备用音效序号 ${indexLabel} 已生效（沿用前序绿线，无需新增）`);
      return { armed, result: applyRes };
    } finally {
      history.end();
    }
  };

  const editToggleAddition = (flag: keyof HitSoundFlags) => {
    const targets = selectedObjects();
    const bodyTarget = resolveBodyEditTarget(targets, partFocusRef.current);
    if (bodyTarget.kind === 'body') {
      if (flag !== 'whistle') {
        toast.warning('滑条身子只有 sliderslide / sliderwhistle：Finish / Clap 不作用于身子（请聚焦头 / 折返 / 尾，或整选滑条）');
        return false;
      }
      runHitsoundEditWithArmedIndex('切换身子 Whistle（sliderwhistle）', targets, () => {
        applyOpsAsTransaction(history, '切换身子 Whistle（sliderwhistle）', toggleBodyWhistleOps(bodyTarget.slider));
      });
      return;
    }
    const nodeTarget = resolveNodeEditTarget(targets, focusedNodeIndicesForEdit());
    if (nodeTarget.kind === 'nodes') {
      const target = !nodeTarget.nodeIndices.every((i) => nodeTarget.slider.edgeSounds[i]?.[flag]);
      runHitsoundEditWithArmedIndex('切换节点 Addition', targets, () => {
        applyOpsAsTransaction(history, '切换节点 Addition', setNodeFlagOps(nodeTarget.slider, nodeTarget.nodeIndices, flag, target));
      }, new Map([[nodeTarget.slider.id, sliderNodeTimes(nodeTarget.slider, nodeTarget.nodeIndices)]]));
      return;
    }
    if (targets.length === 0) {
      mutatePlacementDefaults((d) => ({ ...d, hitSound: { ...d.hitSound, [flag]: !d.hitSound[flag] } }));
      return;
    }
    const turningOn = toggleAdditionTarget(targets, flag);
    const cmds: EditorCommand[] = [...setAdditionOps(targets.filter((t) => t.kind !== 'slider'), flag, turningOn)];
    for (const t of targets) {
      if (t.kind === 'slider') cmds.push(...uniformSliderFlagOps(t as Slider, flag, turningOn));
    }
    runHitsoundEditWithArmedIndex('切换 Addition', targets, () => {
      applyOpsAsTransaction(history, '切换 Addition', cmds);
    });
  };

  const doToggleAddition = (flag: keyof HitSoundFlags) => {
    if (editToggleAddition(flag) !== false) {
      auditionHitsoundEdit();
      emitMascotSoundEvent({ name: flag, action: 'addition' });
    }
  };

  const editSetBank = (scope: 'normal' | 'addition', bank: SampleSetName | 'auto') => {
    const targets = selectedObjects();
    const nodeTarget = resolveNodeEditTarget(targets, focusedNodeIndicesForEdit());
    if (nodeTarget.kind === 'nodes') {
      doSetNodeBank(nodeTarget.nodeIndices, scope, bank);
      return;
    }
    const bodyTarget = resolveBodyEditTarget(targets, partFocusRef.current);
    if (bodyTarget.kind === 'body') {
      const ops =
        bank === 'auto' ? setBankAutoOps([bodyTarget.slider], scope) : setBankOps([bodyTarget.slider], scope, bank);
      runHitsoundEditWithArmedIndex('修改身子 SampleSet', targets, () => {
        applyOpsAsTransaction(history, '修改身子 SampleSet', ops);
      });
      return;
    }
    if (bank === 'auto') {
      const autoScope = scope;
      if (targets.length === 0) {
        mutatePlacementDefaults((d) => ({ ...d, hitSample: applyBankAuto(d.hitSample, autoScope) }));
        return;
      }
      const cmds: EditorCommand[] = [...setBankAutoOps(targets.filter((t) => t.kind !== 'slider'), autoScope)];
      for (const t of targets) {
        if (t.kind === 'slider') cmds.push(...uniformSliderBankAutoOps(t as Slider, autoScope));
      }
      const label = scope === 'addition' ? 'Additions → Auto' : 'SampleSet → Auto';
      runHitsoundEditWithArmedIndex(label, targets, () => {
        applyOpsAsTransaction(history, label, cmds);
      });
      return;
    }
    if (targets.length === 0) {
      mutatePlacementDefaults((d) => ({ ...d, hitSample: applyBankScope(d.hitSample, scope, bank) }));
      return;
    }
    const cmds: EditorCommand[] = [...setBankOps(targets.filter((t) => t.kind !== 'slider'), scope, bank)];
    for (const t of targets) {
      if (t.kind === 'slider') cmds.push(...uniformSliderBankOps(t as Slider, scope, bank));
    }
    runHitsoundEditWithArmedIndex('修改 SampleSet', targets, () => {
      applyOpsAsTransaction(history, '修改 SampleSet', cmds);
    });
  };

  const doSetBank = (scope: 'normal' | 'addition', bank: SampleSetName | 'auto') => {
    editSetBank(scope, bank);
    auditionHitsoundEdit();
    emitMascotSoundEvent({ name: formatMascotBankName(scope, bank), action: 'bank' });
  };

  function doSetNodeBank(nodeIndices: number[], scope: 'normal' | 'addition', bank: SampleSetName | 'auto') {
    const targets = selectedObjects();
    if (targets.length !== 1 || targets[0].kind !== 'slider') return;
    const s = targets[0] as Slider;
    const ops = bank === 'auto' ? setNodesBankAutoOps(s, nodeIndices, scope) : setNodesBankOps(s, nodeIndices, scope, bank);
    runHitsoundEditWithArmedIndex('修改节点 SampleSet', targets, () => {
      applyOpsAsTransaction(history, '修改节点 SampleSet', ops);
    }, new Map([[s.id, sliderNodeTimes(s, nodeIndices)]]));
  }

  const doPartHit = (hit: PartHit, wasSoleSelected: boolean, source: 'playfield' | 'timeline' = 'playfield') => {
    const targets = selectedObjects();
    updatePartFocus(() => {
      if (targets.length === 1 && targets[0].id === hit.objectId && targets[0].kind === 'slider') {
        if (!wasSoleSelected) return null;
        const slider = targets[0] as Slider;
        if (hit.part.kind === 'body') return { kind: 'body' };
        const nodeIndex = partToNodeIndex(hit.part, slider.spanCount);
        if (nodeIndex === null) return null;
        if (source === 'timeline') return { kind: 'nodes', nodeIndices: [nodeIndex] };
        const d = derived.objects.find((o) => o.object.id === slider.id);
        if (!d) return { kind: 'nodes', nodeIndices: [nodeIndex] };
        return { kind: 'nodes', nodeIndices: coincidentNodeIndices(d, nodeIndex) };
      }
      return null;
    });
  };
  useLayoutEffect(() => {
    if (doPartHitRef) doPartHitRef.current = doPartHit;
  });

  const doQuickHitsound = (gesture: QuickHitsoundGesture, source: 'playfield' | 'timeline') => {
    if (!isQuickHitsoundActive()) return;
    const targets = resolveQuickHitsoundTargets(gesture, {
      getObject: (id) => beatmap.getObject(id),
      coincidentNodes:
        source === 'playfield'
          ? (objectId, nodeIndex) => {
              const d = derived.objects.find((o) => o.object.id === objectId);
              return d ? coincidentNodeIndices(d, nodeIndex) : [nodeIndex];
            }
          : undefined,
    });
    if (targets.length === 0) return;
    const preset = placementDefaultsRef.current ?? { hitSound: defaultHitSound(), hitSample: defaultHitSample() };
    const wholeObjects = new Set(targets.filter((t) => !t.nodeIndices).map((t) => t.object.id));
    const nodeTimes = new Map<string, number[]>();
    for (const { object, nodeIndices } of targets) {
      if (object.kind === 'slider' && nodeIndices && !wholeObjects.has(object.id)) {
        nodeTimes.set(object.id, [...(nodeTimes.get(object.id) ?? []), ...sliderNodeTimes(object, nodeIndices)]);
      }
    }
    const applied = runHitsoundEditWithArmedIndex(
      '右键覆盖／恢复音效',
      targets.map((t) => t.object),
      () => applyOpsAsTransaction(history, '右键覆盖／恢复音效', quickHitsoundToggle.ops(targets, preset)),
      nodeTimes,
    );
    updatePartFocus(() => quickHitsoundFocus(gesture, targets));
    if (!applied) setNotice(`右键覆盖／恢复音效：${targets.length} 个物件`);
  };
  useEffect(() => {
    quickHitsoundRef.current = doQuickHitsound;
  });

  const toggleQuickHitsound = () => {
    if (editModeRef.current !== 'sound') return;
    const next = { ...featurePrefs, quickHitsound: !featurePrefs.quickHitsound };
    quickHitsoundEnabledRef.current = next.quickHitsound;
    if (!next.quickHitsound) auditioner.stopUrl();
    setFeaturePrefs(next);
    saveFeaturePrefs(next);
    toast.success(next.quickHitsound ? '已开启鼠标右键快速加音效' : '已关闭鼠标右键快速加音效');
  };

  const toggleInstantTimelineSeek = () => {
    const next = { ...featurePrefs, instantTimelineSeek: !instantTimelineSeekRef.current };
    instantTimelineSeekRef.current = next.instantTimelineSeek;
    setFeaturePrefs(next);
    saveFeaturePrefs(next);
    toast.success(next.instantTimelineSeek
      ? '已开启时间轴瞬间跳转（无滚动动画）'
      : '已关闭时间轴瞬间跳转（恢复滚动动画）');
  };

  const doCycleNodeFocus = (dir: 1 | -1): boolean => {
    const targets = selectedObjects();
    if (targets.length !== 1 || targets[0].kind !== 'slider') return false;
    const count = (targets[0] as Slider).spanCount + 1;
    updatePartFocus((cur) => cyclePartFocus(cur, count, dir));
    return true;
  };

  const reconcileNodeFocus = () => {
    const targets = selectedObjects();
    updatePartFocus((cur) => {
      if (targets.length === 1 && targets[0].kind === 'slider') {
        return clampPartFocus(cur, (targets[0] as Slider).spanCount + 1);
      }
      return null;
    });
  };

  const doCopyHitsound = () => {
    const targets = selectedObjects();
    if (targets.length === 0) return;
    hitsoundClipboardRef.current = copyHitSoundFrom(targets[0]);
    setNotice(`已复制 hitsound（${targets[0].kind}）`);
  };

  const doPasteHitsound = () => {
    const clip = hitsoundClipboardRef.current;
    const targets = selectedObjects();
    if (!clip || targets.length === 0) return;
    const applied = runHitsoundEditWithArmedIndex('粘贴 hitsound', targets, () => {
      applyOpsAsTransaction(history, '粘贴 hitsound', buildPasteHitSoundCommands(targets, clip));
    });
    if (!applied) setNotice(`已粘贴 hitsound → ${targets.length} 个物件`);
  };

  return {
    doToggleAddition,
    doSetBank,
    doPartHit,
    toggleQuickHitsound,
    toggleInstantTimelineSeek,
    doCycleNodeFocus,
    reconcileNodeFocus,
    doCopyHitsound,
    doPasteHitsound,
  };
}
