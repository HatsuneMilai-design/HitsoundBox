import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildBuiltinDrumsLibrary,
  DRUM_LIBRARY_BASE_URL,
  DRUM_LIBRARY_NAME,
  DRUM_LIBRARY_ROOT,
  formatDrumDisplayName,
  preloadBuiltinDrumsLibrary,
  SITE_LIBRARY_NAME,
  translateDrumLabel,
} from '@/lib/builtinDrums';
import type { DrumCatalog } from '@/workshop/drumCatalog';

describe('builtinDrums 站内鼓组音效库与全中文翻译', () => {
  it('构建三套鼓组与中文大类目录树并保留原样本路径', () => {
    const sampleBase = {
      mic: '',
      velocity: 3,
      roundRobin: null,
      bytes: 1024,
      duration: 0.4,
      frames: 100,
      sampleRate: 44100,
      channels: 1,
      bits: 16,
      sha256: 'hash',
    };
    const catalog: DrumCatalog = {
      version: 1,
      packs: [
        {
          id: 'black-pearl',
          samples: [
            { ...sampleBase, file: '38-Pearl-14-Snare-3.wav', label: 'Pearl-14-军鼓', category: '军鼓' },
            { ...sampleBase, file: '49-SabianAA-16-Crash-3.wav', label: 'SabianAA-16-Crash', category: '镲片' },
          ],
        },
        {
          id: 'red-zeppelin',
          samples: [
            { ...sampleBase, file: '36-Ludwig-26-Kick-3.wav', label: 'Ludwig-26-底鼓', category: '底鼓' },
          ],
        },
        {
          id: 'gogodze',
          samples: [
            { ...sampleBase, file: 'front_mic/ks_vl1_rr1.wav', label: '底鼓', category: '底鼓', mic: 'front_mic', velocity: 1, roundRobin: 1 },
          ],
        },
      ],
    };

    const { sounds, tree } = buildBuiltinDrumsLibrary(catalog);
    expect(tree.name).toBe(SITE_LIBRARY_NAME);
    expect(tree.path).toBe(DRUM_LIBRARY_ROOT);
    expect(tree.count).toBe(4);
    expect(tree.children.map((n) => n.name)).toEqual([DRUM_LIBRARY_NAME]);
    expect(tree.children[0].path).toBe(`${DRUM_LIBRARY_ROOT}/${DRUM_LIBRARY_NAME}`);
    expect(tree.children[0].children.map((n) => n.name)).toEqual(['黑珍珠', '红飞艇', '复古闷鼓 II']);
    expect(sounds.map((s) => s.name)).toEqual([
      '14寸军鼓 力度3.wav',
      '16寸吊镲 力度3.wav',
      '26寸底鼓 力度3.wav',
      '底鼓（前方麦克风） 力度1 轮询1.wav',
    ]);
    for (const s of sounds) {
      expect(s.baseUrl).toBe(DRUM_LIBRARY_BASE_URL);
      expect(s.name.slice(0, -4)).not.toMatch(/[A-Za-z]/);
    }
  });

  it('鼓件与品牌术语映射准确', () => {
    expect(translateDrumLabel('JojoMayer-2-鼓棒敲击')).toBe('鼓棒敲击');
    expect(translateDrumLabel('Sabian-13-踩镲Swish')).toBe('13寸踩镲扫击');
    expect(translateDrumLabel('SabianAAX-20-止音Ride')).toBe('20寸止音叮叮镲');
    expect(translateDrumLabel('SabianAAX-20-RideShank')).toBe('20寸叮叮镲身');
    expect(translateDrumLabel('Maraca')).toBe('沙锤');
    expect(formatDrumDisplayName({
      file: 'x.wav',
      label: 'Paiste-22-Crash',
      category: '镲片',
      mic: '',
      velocity: 5,
      roundRobin: null,
      bytes: 100,
      duration: 1,
      frames: 100,
      sampleRate: 44100,
      channels: 1,
      bits: 16,
      sha256: 'abc',
    })).toBe('22寸吊镲 力度5.wav');
  });

  it('桌面端提供启动预加载入口并在目录树与侧栏标记本地内置音效', () => {
    expect(typeof preloadBuiltinDrumsLibrary).toBe('function');
    const desktopRoot = new URL('../', import.meta.url);
    const shell = readFileSync(new URL('src/desktop/DesktopShell.tsx', desktopRoot), 'utf8');
    const tree = readFileSync(new URL('src/components/CategoryTree.tsx', desktopRoot), 'utf8');
    const panel = readFileSync(new URL('src/editor/SoundLibraryPanel.tsx', desktopRoot), 'utf8');
    expect(shell).toContain('preloadBuiltinDrumsLibrary()');
    expect(tree).toContain('useBuiltinDrums(true)');
    expect(tree).toContain('客户端内置音效');
    expect(panel).toContain('useBuiltinDrums(true)');
    expect(panel).toContain('客户端内置音效');
  });
});
