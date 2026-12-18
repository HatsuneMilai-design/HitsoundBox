import { layersOfSampleSource } from './compositeSamples';
// hitsound 样本解析（EDITOR_MIGRATION_PLAN §F.2/F.3）：
// (bank, name, customIndex, sampleRef?, rawFilename?) → 可 fetch 的 URL 或 null（缺失）。
//
// 优先级：
// 1. sampleRef（音效库 entryKey 引用）→ 该条目真实 URL（复用 lib/api entryKeyUrl
//    的 /sounds、/community/:id、__extra__、静态资产规则）；注入 exists 且判定 'no'
//    （条目已被删除）→ 记 ref-missing 并回退默认 bank（§F.3 缺失处理）；
// 2. rawFilename 命中工程内嵌样本（Phase 9 .osz 导入，getEmbeddedUrl 注入 ObjectURL
//    查找）→ 该 URL；未命中不记缺失，继续回退；
// 3. customIndex ≥ 1 → 谱面音效文件表（2026-10-08，取代旧编辑器音效槽）：
//    序号 1 查 `{bank}-{name}` → `{name}`；2026-10-13 用户确认 N≥2 只查自身
//    `{bank}-{name}{N}`（beatmapSamples.sampleLookupKeys；来源 = 内嵌文件 / 音效库条目）。
//    没有 / 来源不可用 → 默认规则 4，不跨序号借用；序号 0 不查谱面音效；
// 4. 官方 stable 静态资产：/samples/official/v2/{bank}/{name}.wav（以
//    officialStable 清单为准，清单外 → null）；无 bank 变体的样本（spinnerspin/
//    spinnerbonus，官方清单在 spinner/ 下）按 ppy HitSampleInfo.LookupNames 末项
//    `Gameplay/{Name}` 回退到无 bank 路径（2026-10-07 循环声道扩展）。
//
// 失效 / 畸形库引用或清单外名称记 missing（导出警告用）；本序号未设置文件直接默认，不计缺失。

import { entryKeyUrl } from '@/lib/api';
import { OFFICIAL_STABLE_SOUNDS, STABLE_BASE_URL } from '@/lib/officialStable';
import type { ExistsResult } from '@/lib/sounds/soundLibraryService';
import type { BeatmapSampleLayer, BeatmapSampleSource, SampleRef, SampleSetName } from '../beatmap/types';
import { sampleLookupKeys } from './beatmapSamples';
import type { HitSoundSampleSpec } from './eventTable';

/** 官方 stable 清单内的相对路径集合（`${bank}/${file}`）。 */
const OFFICIAL_PATHS: ReadonlySet<string> = new Set(OFFICIAL_STABLE_SOUNDS.map((s) => s.path));

/**
 * 无 bank 变体的 gameplay 样本目录（ppy LookupNames 第三项 `Gameplay/{Name}`）：
 * 官方清单中 spinnerspin / spinnerbonus 位于 spinner/，不分 normal/soft/drum。
 */
const BANKLESS_DIRS: readonly string[] = ['spinner'];

/** entryKey（baseUrl + '|' + path）→ URL；畸形返回 null。 */
export function sampleRefUrl(ref: SampleRef): string | null {
  return entryKeyUrl(ref.entryKey);
}

export interface MissingSample {
  bank: SampleSetName;
  name: string;
  customIndex: number;
  sampleRef?: SampleRef;
  reason: 'ref-malformed' | 'ref-missing' | 'not-in-manifest';
}

export interface SampleResolverOptions {
  /** Personal skin defaults, after beatmap-specific files and before official sounds. */
  getSkinSample?: (bank: SampleSetName, name: string) => string | null;
  /** 谱面音效文件表查找（查找键 → 来源；缺省 = 无谱面音效）。 */
  getSampleFile?: (key: string) => BeatmapSampleSource | undefined;
  /**
   * 条目存在性判定（Phase 7 注入 soundLibraryService.exists）。
   * 同步三态：'no' → ref-missing + 回退默认 bank；'unknown'（目录未加载）乐观放行。
   */
  exists?: (entryKey: string) => ExistsResult;
  /**
   * Phase 9：工程内嵌样本查找（.osz 带入的未回配样本）。
   * rawFilename → ObjectURL；未命中返回 null（继续槽位/官方回退，不记缺失）。
   */
  getEmbeddedUrl?: (rawFilename: string) => string | null;
}

export class SampleResolver {
  private readonly getSampleFile: (key: string) => BeatmapSampleSource | undefined;
  private readonly exists: ((entryKey: string) => ExistsResult) | null;
  private getEmbeddedUrl: ((rawFilename: string) => string | null) | null;
  private readonly missingList: MissingSample[] = [];
  private readonly missingKeys = new Set<string>();
  private readonly getSkinSample: SampleResolverOptions['getSkinSample'];

  constructor(options: SampleResolverOptions = {}) {
    this.getSkinSample = options.getSkinSample;
    this.getSampleFile = options.getSampleFile ?? (() => undefined);
    this.exists = options.exists ?? null;
    this.getEmbeddedUrl = options.getEmbeddedUrl ?? null;
  }

  setEmbeddedUrlResolver(resolver: ((rawFilename: string) => string | null) | null): void {
    this.getEmbeddedUrl = resolver;
  }

  /** 缺失清单（导出警告用；按解析键去重）。 */
  get missing(): readonly MissingSample[] {
    return this.missingList;
  }

  clearMissing(): void {
    this.missingList.length = 0;
    this.missingKeys.clear();
  }

  resolve(bank: SampleSetName, name: string, customIndex: number, sampleRef?: SampleRef, rawFilename?: string): string | null {
    return this.resolveAll(bank, name, customIndex, sampleRef, rawFilename)[0] ?? null;
  }

  resolveAll(bank: SampleSetName, name: string, customIndex: number, sampleRef?: SampleRef, rawFilename?: string): string[] {
    if (sampleRef) {
      const url = sampleRefUrl(sampleRef);
      if (!url) {
        this.recordMissing({ bank, name, customIndex, sampleRef, reason: 'ref-malformed' });
        return [];
      }
      if (this.exists?.(sampleRef.entryKey) !== 'no') return [url];
      this.recordMissing({ bank, name, customIndex, sampleRef, reason: 'ref-missing' });
    }
    if (rawFilename) {
      const url = this.getEmbeddedUrl?.(rawFilename);
      if (url) return [url];
    }
    for (const key of sampleLookupKeys(bank, name, customIndex)) {
      const source = this.getSampleFile(key);
      if (!source) continue;
      const urls: string[] = [];
      for (const layer of layersOfSampleSource(source)) {
        const url = this.resolveLayer(layer);
        if (url) urls.push(url);
        else if (layer.kind === 'library') {
          this.recordMissing({ bank, name, customIndex, sampleRef: layer,
            reason: sampleRefUrl(layer) ? 'ref-missing' : 'ref-malformed' });
        }
      }
      if (urls.length) return urls;
    }
    const url = this.defaultUrl(bank, name);
    if (url) return [url];
    this.recordMissing({ bank, name, customIndex, sampleRef, reason: 'not-in-manifest' });
    return [];
  }

  resolveLayer(layer: BeatmapSampleLayer): string | null {
    switch (layer.kind) {
      case 'embedded': return this.getEmbeddedUrl?.(layer.filename) ?? null;
      case 'library': return this.exists?.(layer.entryKey) === 'no' ? null : sampleRefUrl(layer);
      case 'default': return this.defaultUrl(layer.bank, layer.name);
    }
  }

  private defaultUrl(bank: SampleSetName, name: string): string | null {
    const skinUrl = this.getSkinSample?.(bank, name);
    if (skinUrl) return skinUrl;
    const path = `${bank}/${name}.wav`;
    if (OFFICIAL_PATHS.has(path)) return `${STABLE_BASE_URL}/${path}`;
    // ppy LookupNames：{bank}-{name} 未命中 → 无 bank 的 {name}（spinnerspin 等）。
    for (const dir of BANKLESS_DIRS) {
      const bankless = `${dir}/${name}.wav`;
      if (OFFICIAL_PATHS.has(bankless)) return `${STABLE_BASE_URL}/${bankless}`;
    }
    return null;
  }

  resolveSpecAll(spec: HitSoundSampleSpec): string[] {
    return this.resolveAll(spec.bank, spec.name, spec.customIndex, spec.sampleRef, spec.rawFilename);
  }

  /** 以事件表样本规格解析。 */
  resolveSpec(spec: HitSoundSampleSpec): string | null {
    return this.resolve(spec.bank, spec.name, spec.customIndex, spec.sampleRef, spec.rawFilename);
  }

  private recordMissing(m: MissingSample): null {
    const key = `${m.bank}|${m.name}|${m.customIndex}|${m.sampleRef?.entryKey ?? ''}|${m.reason}`;
    if (!this.missingKeys.has(key)) {
      this.missingKeys.add(key);
      this.missingList.push(m);
    }
    return null;
  }
}
