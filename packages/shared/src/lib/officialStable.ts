/**
 * officialStable — osu! 官方默认音效（stable 默认皮肤 · emersion/osu-skin-default）。
 *
 * 文件随站点打包在 public/samples/official/v2/<组>/<文件>，本地 dev 与
 * Cloudflare ASSETS 都以 /samples/official/v2/... 直接伺服，无需进 R2。
 * v2 路径即版本号：旧 lazer 文件曾被浏览器 IndexedDB 按 URL 缓存，
 * 换路径后缓存自然失效，杜绝新旧混杂。
 *
 * 本模块提供：
 *  - OFFICIAL_STABLE_SOUNDS：注入音效索引的静态 SoundEntry 列表
 *    （baseUrl 指向 /samples/official/v2，试听/波形/拖放/导出走既有通道）；
 *  - OFFICIAL_STABLE_TREE：左侧目录树的静态 TreeNode
 *    （osu!stable官方音效 → Normal/Soft/Drum/Taiko/Spinner/界面/倒计时/其他 → 各音效）；
 *  - withOfficialStableSounds()：把静态条目并入 /api/sounds 结果。
 */
import type { SoundEntry, SoundsIndex, TreeNode } from '../types';

export const STABLE_ROOT = 'osu!stable官方音效';
export const STABLE_SUBFOLDER = 'Stable';
export const STABLE_LIBRARY_NAME = 'osu!音效库';
export const STABLE_INDEX_PREFIX = '__stable__/';
export const STABLE_BASE_URL = '/samples/official/v2';

/** [目录, 分组显示名, 类型名（末级目录）, 文件名, 字节数] — 与 emersion/osu-skin-default 一致。 */
const FILES: readonly (readonly [string, string, string, string, number])[] = [
  // Normal 组
  ['normal', 'Normal', 'hitnormal', 'hitnormal.wav', 201380],
  ['normal', 'Normal', 'hitwhistle', 'hitwhistle.wav', 213964],
  ['normal', 'Normal', 'hitfinish', 'hitfinish.wav', 300336],
  ['normal', 'Normal', 'hitclap', 'hitclap.wav', 18368],
  ['normal', 'Normal', 'sliderslide', 'sliderslide.wav', 223744],
  ['normal', 'Normal', 'slidertick', 'slidertick.wav', 94284],
  ['normal', 'Normal', 'sliderwhistle', 'sliderwhistle.wav', 67256],
  // Soft 组
  ['soft', 'Soft', 'hitnormal', 'hitnormal.wav', 145508],
  ['soft', 'Soft', 'hitwhistle', 'hitwhistle.wav', 145548],
  ['soft', 'Soft', 'hitfinish', 'hitfinish.wav', 402392],
  ['soft', 'Soft', 'hitclap', 'hitclap.wav', 19476],
  ['soft', 'Soft', 'sliderslide', 'sliderslide.wav', 103760],
  ['soft', 'Soft', 'slidertick', 'slidertick.wav', 117804],
  ['soft', 'Soft', 'sliderwhistle', 'sliderwhistle.wav', 47580],
  // Drum 组
  ['drum', 'Drum', 'hitnormal', 'hitnormal.wav', 145508],
  ['drum', 'Drum', 'hitwhistle', 'hitwhistle.wav', 70492],
  ['drum', 'Drum', 'hitfinish', 'hitfinish.wav', 115100],
  ['drum', 'Drum', 'hitclap', 'hitclap.wav', 115528],
  ['drum', 'Drum', 'sliderslide', 'sliderslide.wav', 103760],
  ['drum', 'Drum', 'slidertick', 'slidertick.wav', 68364],
  ['drum', 'Drum', 'sliderwhistle', 'sliderwhistle.wav', 67256],
  // Taiko 组
  ['taiko', 'Taiko', 'normal-hitnormal', 'taiko-normal-hitnormal.wav', 208300],
  ['taiko', 'Taiko', 'normal-hitwhistle', 'taiko-normal-hitwhistle.wav', 243580],
  ['taiko', 'Taiko', 'normal-hitfinish', 'taiko-normal-hitfinish.wav', 276956],
  ['taiko', 'Taiko', 'normal-hitclap', 'taiko-normal-hitclap.wav', 140016],
  ['taiko', 'Taiko', 'soft-hitnormal', 'taiko-soft-hitnormal.wav', 76640],
  ['taiko', 'Taiko', 'soft-hitwhistle', 'taiko-soft-hitwhistle.wav', 164948],
  ['taiko', 'Taiko', 'soft-hitfinish', 'taiko-soft-hitfinish.wav', 171044],
  ['taiko', 'Taiko', 'soft-hitclap', 'taiko-soft-hitclap.wav', 133012],
  // Spinner 组
  ['spinner', 'Spinner', 'spinnerspin', 'spinnerspin.wav', 36868],
  ['spinner', 'Spinner', 'spinnerbonus', 'spinnerbonus.wav', 309536],
  // 界面
  ['ui', '界面', 'menuback', 'menuback.wav', 132064],
  ['ui', '界面', 'menuclick', 'menuclick.wav', 93980],
  ['ui', '界面', 'menuhit', 'menuhit.wav', 170660],
  // 倒计时
  ['countdown', '倒计时', 'count', 'count.wav', 12852],
  ['countdown', '倒计时', 'count1s', 'count1s.wav', 20508],
  ['countdown', '倒计时', 'count2s', 'count2s.wav', 25992],
  ['countdown', '倒计时', 'count3s', 'count3s.wav', 16518],
  ['countdown', '倒计时', 'readys', 'readys.wav', 39792],
  ['countdown', '倒计时', 'gos', 'gos.wav', 24510],
  // 其他
  ['other', '其他', 'applause', 'applause.mp3', 141363],
  ['other', '其他', 'combobreak', 'combobreak.mp3', 20880],
  ['other', '其他', 'failsound', 'failsound.mp3', 46287],
  ['other', '其他', 'sectionfail', 'sectionfail.mp3', 25578],
  ['other', '其他', 'sectionpass', 'sectionpass.mp3', 27144],
];

export const OFFICIAL_STABLE_SOUNDS: SoundEntry[] = FILES.map(([dir, group, _kind, file, size]) => ({
  name: file,
  path: `${dir}/${file}`,
  category: `${STABLE_ROOT}/${STABLE_SUBFOLDER}/${group}`,
  format: file.split('.').pop() ?? 'wav',
  size,
  duration: null, // 波形组件解码后自行得出时长
  baseUrl: STABLE_BASE_URL,
}));

function buildTree(): TreeNode {
  const groupOrder: string[] = [];
  const countByGroup = new Map<string, number>();
  for (const [, group] of FILES) {
    if (!countByGroup.has(group)) {
      countByGroup.set(group, 0);
      groupOrder.push(group);
    }
    countByGroup.set(group, (countByGroup.get(group) ?? 0) + 1);
  }
  const stableNode: TreeNode = {
    name: STABLE_SUBFOLDER,
    path: `${STABLE_ROOT}/${STABLE_SUBFOLDER}`,
    count: FILES.length,
    files: 0,
    children: groupOrder.map((group) => {
      const n = countByGroup.get(group) ?? 0;
      return {
        name: group,
        path: `${STABLE_ROOT}/${STABLE_SUBFOLDER}/${group}`,
        count: n,
        files: n,
        children: [],
      };
    }),
  };
  return {
    name: STABLE_LIBRARY_NAME,
    path: STABLE_ROOT,
    count: FILES.length,
    files: 0,
    children: [stableNode],
  };
}

export const OFFICIAL_STABLE_TREE: TreeNode = buildTree();

/** 把官方默认音效条目并入音效索引（幂等：已注入则不重复追加）。 */
export function withOfficialStableSounds(idx: SoundsIndex): SoundsIndex {
  if (idx.sounds.some((s) => s.category.startsWith(STABLE_ROOT + '/'))) return idx;
  return { ...idx, count: idx.count + OFFICIAL_STABLE_SOUNDS.length, sounds: [...idx.sounds, ...OFFICIAL_STABLE_SOUNDS] };
}
