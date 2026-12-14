import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildBuiltinDrumsLibrary,
  DRUM_CATEGORY_ORDER,
  DRUM_LIBRARY_BASE_URL,
  DRUM_LIBRARY_NAME,
  DRUM_LIBRARY_ROOT,
  formatDrumDisplayName,
  INSTRUMENT_LIBRARY_BASE_URL,
  SITE_LIBRARY_NAME,
  SITE_LIBRARY_TOTAL_COUNT,
  translateDrumLabel,
} from '@/lib/builtinDrums';
import { buildSiteSoundDownloadPlan } from '@/lib/userSoundDownload';
import type { DrumCatalog } from '@/workshop/drumCatalog';
import type { InstrumentCatalog } from '@/workshop/instrumentCatalog';

const webRoot = new URL('../', import.meta.url);

describe('builtinDrums 站内鼓组音效库与全中文翻译', () => {
  it('全部 1957 个真实鼓组样本完成中文命名且按三套鼓组与六大鼓件分级', () => {
    const catalog = JSON.parse(readFileSync(new URL('public/samples/drums/catalog.json', webRoot), 'utf8')) as DrumCatalog;
    const { sounds, tree } = buildBuiltinDrumsLibrary(catalog);

    expect(tree.name).toBe(SITE_LIBRARY_NAME);
    expect(tree.path).toBe(DRUM_LIBRARY_ROOT);
    expect(tree.count).toBe(1957);
    expect(sounds).toHaveLength(1957);
    expect(tree.children.map((n) => n.name)).toEqual([DRUM_LIBRARY_NAME]);

    const drumsGroup = tree.children[0];
    expect(drumsGroup.path).toBe(`${DRUM_LIBRARY_ROOT}/${DRUM_LIBRARY_NAME}`);
    expect(drumsGroup.count).toBe(1957);
    expect(drumsGroup.children.map((n) => n.name)).toEqual(['黑珍珠', '红飞艇', '复古闷鼓 II']);

    for (const packNode of drumsGroup.children) {
      expect(packNode.children.length).toBeGreaterThan(0);
      for (const catNode of packNode.children) {
        expect(DRUM_CATEGORY_ORDER as readonly string[]).toContain(catNode.name);
        expect(catNode.children).toEqual([]);
        const matching = sounds.filter((s) => s.category === catNode.path);
        expect(matching).toHaveLength(catNode.count);
      }
    }

    for (const sound of sounds) {
      expect(sound.baseUrl).toBe(DRUM_LIBRARY_BASE_URL);
      expect(sound.name.endsWith('.wav')).toBe(true);
      const stem = sound.name.slice(0, -4);
      expect(stem).not.toMatch(/[A-Za-z]/);
    }
  });

  it('鼓件与品牌术语映射准确', () => {
    expect(translateDrumLabel('JojoMayer-2-鼓棒敲击')).toBe('鼓棒敲击');
    expect(translateDrumLabel('SabianAA-16-止音Crash')).toBe('16寸止音吊镲');
    expect(translateDrumLabel('SabianAAX-20-RideBell')).toBe('20寸叮叮镲帽');
    expect(translateDrumLabel('Wuhan-18-ChinaCrash')).toBe('18寸中国镲');
    expect(translateDrumLabel('Zildjian-10-Splash')).toBe('10寸水镲');
    expect(translateDrumLabel('Maraca')).toBe('沙锤');
    expect(formatDrumDisplayName({
      file: 'front_mic/ks_vl1_rr1.wav',
      label: '底鼓',
      category: '底鼓',
      mic: 'front_mic',
      velocity: 1,
      roundRobin: 1,
      bytes: 100,
      duration: 0.5,
      frames: 100,
      sampleRate: 44100,
      channels: 1,
      bits: 16,
      sha256: 'abc',
    })).toBe('底鼓（前方麦克风） 力度1 轮询1.wav');
  });

  it('站内音效库直接平铺真实鼓组与四套乐器采样，支持整库与子目录下载计划', () => {
    const drumCatalog = JSON.parse(readFileSync(new URL('public/samples/drums/catalog.json', webRoot), 'utf8')) as DrumCatalog;
    const instrumentCatalog = JSON.parse(readFileSync(new URL('public/samples/instruments/catalog.json', webRoot), 'utf8')) as InstrumentCatalog;
    const { sounds, tree } = buildBuiltinDrumsLibrary(drumCatalog, instrumentCatalog);

    expect(tree.name).toBe(SITE_LIBRARY_NAME);
    expect(tree.count).toBe(SITE_LIBRARY_TOTAL_COUNT);
    expect(sounds).toHaveLength(3947);
    expect(tree.children.map((n) => n.name)).toEqual([
      '真实鼓组',
      'KW 立式钢琴',
      '西班牙古典吉他',
      'Black And Green 电吉他',
      'VSCO 小提琴',
    ]);

    const pianoSounds = sounds.filter((s) => s.category.startsWith(`${DRUM_LIBRARY_ROOT}/KW 立式钢琴/`));
    expect(pianoSounds).toHaveLength(66);
    expect(pianoSounds[0].baseUrl).toBe(INSTRUMENT_LIBRARY_BASE_URL);
    expect(pianoSounds[0].rootNote).toBeTypeOf('number');

    const fullPlan = buildSiteSoundDownloadPlan(sounds);
    expect(fullPlan).toHaveLength(3947);
    const pianoPlan = buildSiteSoundDownloadPlan(sounds, `${DRUM_LIBRARY_ROOT}/KW 立式钢琴`);
    expect(pianoPlan).toHaveLength(66);
    expect(pianoPlan[0].relativePath.startsWith('强奏/')).toBe(true);
  });
});
