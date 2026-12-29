export type MapsetBeatmapIssueKind =
  | 'overlapping-green-lines'
  | 'offscreen-objects'
  | 'overlapping-objects'
  | 'missing-red-line'
  | 'unsnapped-objects';

export interface MapsetBeatmapIssue {
  kind: MapsetBeatmapIssueKind;
  signature: string;
  count: number;
  firstTimeMs: number;
  firstObjectId?: string;
  summary: string;
}

export type MapsetToolsTargetDiffs = 'current' | 'all' | 'other' | string[];

export type MapsetToolsObjectSelector =
  | { kind: 'selected' }
  | { kind: 'ids'; ids: string[] }
  | { kind: 'time_range'; startMs: number; endMs: number; objectKinds?: ('circle' | 'slider' | 'spinner')[] }
  | { kind: 'nearest'; timeMs: number; objectKinds?: ('circle' | 'slider' | 'spinner')[] }
  | { kind: 'all'; objectKinds?: ('circle' | 'slider' | 'spinner')[] };

export interface MapsetToolsHitSoundPatch {
  whistle?: boolean;
  finish?: boolean;
  clap?: boolean;
}

export type MapsetToolsSampleBankChoice = 'auto' | 'normal' | 'soft' | 'drum';

export type MapsetToolsRgbTuple = [number, number, number];

export type MapsetToolsMetadataSyncField =
  | 'title'
  | 'titleUnicode'
  | 'artist'
  | 'artistUnicode'
  | 'creator'
  | 'source'
  | 'tags';

export type MapsetToolsGeneralSyncField =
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

export type MapsetToolsOperation =
  | {
      op: 'sync_colours';
      sourceDifficulty?: string;
      targetDifficulties: MapsetToolsTargetDiffs;
      comboColours?: MapsetToolsRgbTuple[];
      sliderTrackOverride?: MapsetToolsRgbTuple | null;
      sliderBorder?: MapsetToolsRgbTuple | null;
      includeSliderColours?: boolean;
    }
  | {
      op: 'sync_metadata';
      sourceDifficulty?: string;
      targetDifficulties: MapsetToolsTargetDiffs;
      fields: MapsetToolsMetadataSyncField[];
      overrides?: Partial<Record<MapsetToolsMetadataSyncField, string>>;
    }
  | {
      op: 'sync_general';
      sourceDifficulty?: string;
      targetDifficulties: MapsetToolsTargetDiffs;
      fields: MapsetToolsGeneralSyncField[];
      overrides?: Partial<Record<MapsetToolsGeneralSyncField, number | string | boolean>>;
    }
  | {
      op: 'sync_background';
      sourceDifficulty?: string;
      targetDifficulties: MapsetToolsTargetDiffs;
      backgroundFilename?: string;
    }
  | {
      op: 'copy_hitsounds';
      sourceDifficulty?: string;
      targetDifficulties: MapsetToolsTargetDiffs;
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
      targetDifficulties?: MapsetToolsTargetDiffs;
      target?: MapsetToolsObjectSelector;
      divisors?: number[];
      toleranceMs?: number;
      includeSliderTails?: boolean;
      includeSpinnerEnds?: boolean;
    }
  | {
      op: 'edit_objects';
      target: MapsetToolsObjectSelector;
      hitSound?: MapsetToolsHitSoundPatch;
      normalSet?: MapsetToolsSampleBankChoice;
      additionSet?: MapsetToolsSampleBankChoice;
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

export interface MapsetToolsProposal {
  id: string;
  title: string;
  summary: string[];
  warnings?: string[];
  operations: MapsetToolsOperation[];
}

export interface MapsetToolsAffectedDiff {
  id: string;
  version: string;
  isCurrent: boolean;
  isRaw: boolean;
  changes: string[];
}

export interface MapsetToolsPreview {
  canApply: boolean;
  blockedReason?: 'live_readonly' | 'sound_mode_locked' | 'empty_diff' | 'no_changes';
  blockedMessage?: string;
  requiresObjectEditing: boolean;
  affectedDifficulties: MapsetToolsAffectedDiff[];
  affectedObjectCount: number;
  warnings: string[];
  focusTimeMs: number | null;
}

export interface MapsetToolsRollbackToken {
  id: string;
  label: string;
  createdAt: number;
}

export type MapsetToolsApplyResult =
  | {
      ok: true;
      summary: string;
      affectedDiffCount: number;
      rollbackToken: MapsetToolsRollbackToken;
      focusTimeMs: number | null;
    }
  | {
      ok: false;
      error: string;
    };

export interface MapsetToolsEditorState {
  editMode: 'sound' | 'objects';
  liveReadOnly: boolean;
  playheadMs: number;
  beatDivisor: number;
  selectedIds: string[];
}
