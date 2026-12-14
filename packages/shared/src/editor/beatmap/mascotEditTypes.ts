export interface MascotClarificationOption {
  id: string;
  label: string;
  detail?: string;
  recommended?: boolean;
}

export interface MascotClarificationRequest {
  question: string;
  options: MascotClarificationOption[];
  multiSelect?: boolean;
  allowCustomInput?: boolean;
  contextHint?: string;
}

export type MascotEditTargetDiffs = 'current' | 'all' | 'other' | string[];

export type MascotObjectSelector =
  | { kind: 'selected' }
  | { kind: 'ids'; ids: string[] }
  | { kind: 'time_range'; startMs: number; endMs: number; objectKinds?: ('circle' | 'slider' | 'spinner')[] }
  | { kind: 'nearest'; timeMs: number; objectKinds?: ('circle' | 'slider' | 'spinner')[] }
  | { kind: 'all'; objectKinds?: ('circle' | 'slider' | 'spinner')[] };

export interface MascotHitSoundPatch {
  whistle?: boolean;
  finish?: boolean;
  clap?: boolean;
}

export type MascotSampleBankChoice = 'auto' | 'normal' | 'soft' | 'drum';

export type MascotRgbTuple = [number, number, number];

export type MascotMetadataSyncField =
  | 'title'
  | 'titleUnicode'
  | 'artist'
  | 'artistUnicode'
  | 'creator'
  | 'source'
  | 'tags';

export type MascotGeneralSyncField =
  | 'audioLeadIn'
  | 'previewTime'
  | 'stackLeniency'
  | 'sampleSet'
  | 'sampleVolume'
  | 'countdown'
  | 'letterboxInBreaks'
  | 'widescreenStoryboard'
  | 'epilepsyWarning'
  | 'samplesMatchPlaybackRate';

export type MascotEditOperation =
  | {
      op: 'sync_colours';
      sourceDifficulty?: string;
      targetDifficulties: MascotEditTargetDiffs;
      comboColours?: MascotRgbTuple[];
      sliderTrackOverride?: MascotRgbTuple | null;
      sliderBorder?: MascotRgbTuple | null;
      includeSliderColours?: boolean;
    }
  | {
      op: 'sync_metadata';
      sourceDifficulty?: string;
      targetDifficulties: MascotEditTargetDiffs;
      fields: MascotMetadataSyncField[];
      overrides?: Partial<Record<MascotMetadataSyncField, string>>;
    }
  | {
      op: 'sync_general';
      sourceDifficulty?: string;
      targetDifficulties: MascotEditTargetDiffs;
      fields: MascotGeneralSyncField[];
      overrides?: Partial<Record<MascotGeneralSyncField, number | string | boolean>>;
    }
  | {
      op: 'sync_background';
      sourceDifficulty?: string;
      targetDifficulties: MascotEditTargetDiffs;
      backgroundFilename?: string;
    }
  | {
      op: 'copy_hitsounds';
      sourceDifficulty?: string;
      targetDifficulties: MascotEditTargetDiffs;
      includeTimingPoints: boolean;
      includeObjects: boolean;
      overwriteExisting: boolean;
      timeToleranceMs?: number;
    }
  | {
      op: 'fix_issues';
      issueKinds: ('overlapping_green_lines')[];
      targetDifficulties?: 'current';
    }
  | {
      op: 'snap_objects';
      targetDifficulties?: MascotEditTargetDiffs;
      target?: MascotObjectSelector;
      divisors?: number[];
      toleranceMs?: number;
      includeSliderTails?: boolean;
      includeSpinnerEnds?: boolean;
    }
  | {
      op: 'edit_objects';
      target: MascotObjectSelector;
      hitSound?: MascotHitSoundPatch;
      normalSet?: MascotSampleBankChoice;
      additionSet?: MascotSampleBankChoice;
      volume?: number;
      customIndex?: number;
      sliderNodeIndex?: number;
    }
  | {
      op: 'edit_timing_points';
      action: 'upsert_green' | 'upsert_red' | 'delete';
      lineKind?: 'green' | 'red' | 'all';
      timeMs: number;
      timeToleranceMs?: number;
      sv?: number;
      bpm?: number;
      meter?: number;
      sampleSet?: 'normal' | 'soft' | 'drum';
      sampleIndex?: number;
      volume?: number;
      kiai?: boolean;
    };

export interface MascotEditProposal {
  id: string;
  title: string;
  summary: string[];
  warnings?: string[];
  operations: MascotEditOperation[];
}

export interface MascotEditAffectedDiff {
  id: string;
  version: string;
  isCurrent: boolean;
  isRaw: boolean;
  changes: string[];
}

export interface MascotEditPreview {
  canApply: boolean;
  blockedReason?: 'live_readonly' | 'sound_mode_locked' | 'empty_diff' | 'no_changes';
  blockedMessage?: string;
  requiresObjectEditing: boolean;
  affectedDifficulties: MascotEditAffectedDiff[];
  affectedObjectCount: number;
  warnings: string[];
  focusTimeMs: number | null;
}

export interface MascotEditRollbackToken {
  id: string;
  label: string;
  createdAt: number;
}

export type MascotEditApplyResult =
  | {
      ok: true;
      summary: string;
      affectedDiffCount: number;
      rollbackToken: MascotEditRollbackToken;
      focusTimeMs: number | null;
    }
  | {
      ok: false;
      error: string;
    };

export interface MascotEditorEditState {
  editMode: 'sound' | 'objects';
  liveReadOnly: boolean;
  playheadMs: number;
  beatDivisor: number;
  selectedIds: string[];
}
