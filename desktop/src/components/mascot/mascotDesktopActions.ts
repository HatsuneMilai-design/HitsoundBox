import { toast } from 'sonner';
import { customSkinActions } from '@/editor/skin/skinManager';
import { checkForAppUpdate } from '@/desktop/updater';
import {
  fetchDesktopLocalSkins,
  loadActiveLocalSkinRef,
  type DesktopLocalSkinSummary,
} from '@/lib/desktopLocalSkins';
import {
  openLocalBeatmapInEditor,
  openLocalFolder,
  queryLocalBeatmapPage,
  queryLocalBeatmapDifficultyPage,
} from '@/desktop/tauriApi';
import { getLocalSoundCacheSnapshot, isLibraryAllowedForUser } from '@/lib/localSoundCache';
import { entryKey, entryUrl, type MascotMood, type MascotPlayableSound } from '@/lib/api';
import type { MascotBeatmapIssue } from '@/editor/beatmap/mascotInspector';
import { readEditorMapsetSnapshotForMascot } from '@/lib/mascotEditorBridge';
import { emitDesktopHostMessage } from '@/lib/desktopBridge';
import { requestLeave } from '@/lib/leaveGuard';
import { OFFICIAL_STABLE_SOUNDS } from '@/lib/officialStable';
import { useStore, type View } from '@/store';

export interface MascotLocalBeatmapCard {
  path: string;
  title: string;
  artist: string;
  creator: string;
  version: string;
  stars: number | null;
  bpm: number;
}

export interface MascotLocalSkinCard {
  folder: string;
  key: string;
  name: string;
  author: string;
  soundCount: number;
}

export interface MascotDesktopQuickAction {
  id: string;
  label: string;
  kind:
    | 'open-songs'
    | 'open-skins'
    | 'open-hitsound'
    | 'open-saved'
    | 'check-update'
    | 'open-settings'
    | 'open-beatmaps';
}

export interface DesktopMascotOutcome {
  handledLocally: boolean;
  reply?: string;
  mood?: MascotMood;
  sweat?: boolean;
  sounds?: MascotPlayableSound[];
  localBeatmaps?: MascotLocalBeatmapCard[];
  localSkins?: MascotLocalSkinCard[];
  quickActions?: MascotDesktopQuickAction[];
}

const DESKTOP_ZH_SOUND_ALIASES: readonly (readonly [string, readonly string[]])[] = [
  ['太鼓', ['taiko']],
  ['底鼓', ['kick', 'bass', 'bd']],
  ['大鼓', ['kick', 'bass']],
  ['军鼓', ['snare', 'sd', 'rim']],
  ['拍手', ['clap', 'hitclap']],
  ['口哨', ['whistle', 'hitwhistle']],
  ['大镲', ['finish', 'hitfinish', 'crash', 'cymbal']],
  ['镲片', ['cymbal', 'crash', 'finish']],
  ['踩镲', ['hat', 'hihat', 'hh']],
  ['通鼓', ['tom']],
  ['钢琴', ['piano']],
  ['吉他', ['guitar']],
  ['小提琴', ['violin']],
  ['柔和', ['soft']],
  ['标准', ['normal', 'hitnormal']],
  ['铃铛', ['bell', 'chime']],
  ['转盘', ['spinner', 'spinnerspin', 'spinnerbonus']],
  ['滑条', ['slider', 'sliderslide', 'slidertick']],
  ['鼓组', ['drum', 'kick', 'snare']],
  ['界面', ['menu', 'ui']],
  ['倒计时', ['count', 'readys', 'gos']],
];

function stripSearchFiller(raw: string): string {
  return raw
    .replace(
      /(?:帮我|请|麻烦|在本地|去本地|从本地|本地|songs|skins|hitsound|缓存|目录|文件夹|里|找一下|查一下|搜一下|找找|搜索|寻找|打开|看看|有没有|来点|给我|推荐|想要|列出|列表|切换|换成|换成个|皮肤|谱面|地图|音效|采样|离线)/gi,
      ' ',
    )
    .replace(/[？?！!。，,、：:"'“”‘’]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function expandDesktopSoundQueries(query: string): string[] {
  const clean = query.trim().slice(0, 120);
  if (!clean) return [];
  const lower = clean.toLowerCase();
  const matched: string[] = [];
  let rem = lower;
  for (const [zh, enList] of DESKTOP_ZH_SOUND_ALIASES) {
    if (rem.includes(zh)) {
      matched.push(...enList);
      rem = rem.replaceAll(zh, ' ');
    }
  }
  const leftover = (rem.match(/[a-z0-9._-]+/gi) ?? []).filter(Boolean);
  const terms: string[] = [];
  for (const t of [...matched, ...leftover, clean.toLowerCase()]) {
    if (t && !terms.includes(t)) terms.push(t);
  }
  return terms.slice(0, 6);
}

/** 检索桌面端本地已缓存 Hitsound 文件夹与随包官方默认音效（离线可用，带完整试听与拖入字段）。 */
export function searchDesktopLocalSounds(
  query: string,
  currentUserId: number | null,
  limit = 8,
): MascotPlayableSound[] {
  const terms = expandDesktopSoundQueries(query);
  if (terms.length === 0) return [];

  const results = new Map<string, MascotPlayableSound>();
  const cacheSnap = getLocalSoundCacheSnapshot();

  // 1. 优先搜索本机 Hitsound 缓存目录里的已下载库
  for (const catalog of Object.values(cacheSnap.cachedUsers)) {
    for (const lib of catalog.libraries) {
      if (!isLibraryAllowedForUser(lib, currentUserId)) continue;
      const files = catalog.filesByLibrary[String(lib.id)] ?? [];
      for (const file of files) {
        const hay = `${file.name} ${file.path} ${file.category} ${lib.library_name} ${(file.tags ?? []).join(' ')}`.toLowerCase();
        if (!terms.some((t) => hay.includes(t))) continue;
        const baseUrl = `/community/${lib.id}`;
        const key = entryKey({ path: file.path, baseUrl });
        if (results.has(key)) continue;
        results.set(key, {
          filename: file.name,
          path: file.path,
          category: file.category,
          format: file.format,
          libraryId: lib.id,
          libraryName: `${lib.library_name} (本地缓存)`,
          official: Boolean(lib.is_system),
          ownerName: lib.owner_username ?? catalog.username ?? '',
          entryKey: key,
          streamUrl: entryUrl({ path: file.path, baseUrl }),
          url: `/?library=${lib.id}${file.category ? `&category=${encodeURIComponent(file.category)}` : ''}`,
        });
        if (results.size >= limit) return [...results.values()];
      }
    }
  }

  // 2. 补充随包离线官方 osu!stable 音效
  for (const file of OFFICIAL_STABLE_SOUNDS) {
    const hay = `${file.name} ${file.path} ${file.category}`.toLowerCase();
    if (!terms.some((t) => hay.includes(t))) continue;
    const key = entryKey(file);
    if (results.has(key)) continue;
    results.set(key, {
      filename: file.name,
      path: file.path,
      category: file.category,
      format: file.format,
      libraryId: 0,
      libraryName: '官方音效库 (本地离线)',
      official: true,
      ownerName: '',
      entryKey: key,
      streamUrl: entryUrl(file),
      url: `/?category=${encodeURIComponent(file.category)}`,
    });
    if (results.size >= limit) break;
  }

  return [...results.values()];
}

async function searchLocalBeatmapCards(
  songsFolder: string,
  expression: string,
  limit = 6,
): Promise<MascotLocalBeatmapCard[]> {
  const query = { songsFolder, expression, modeFilter: 0, statusFilter: 0, sortBy: 'modified' };
  const res = await queryLocalBeatmapPage({ ...query, offset: 0, limit: Math.max(limit, 8) });
  const cards: MascotLocalBeatmapCard[] = [];
  const chosen = await Promise.all(res.sets.slice(0, limit).map(async set => {
    if (set.difficultyCount <= 1) return set.representative;
    const page = await queryLocalBeatmapDifficultyPage(set, { ...query, revision: res.revision,
      offset: 0, limit: 1, recommended: true });
    return page.error || page.revision !== res.revision ? null : page.difficulties[0];
  }));
  for (const diff of chosen) {
    if (!diff?.path) continue;
    cards.push({
      path: diff.path,
      title: diff.titleUnicode || diff.title || diff.folder,
      artist: diff.artistUnicode || diff.artist || '',
      creator: diff.creator || '',
      version: diff.version || 'Default',
      stars: typeof diff.stars === 'number' && Number.isFinite(diff.stars) ? diff.stars : null,
      bpm: typeof diff.bpm === 'number' && Number.isFinite(diff.bpm) ? Math.round(diff.bpm) : 0,
    });
    if (cards.length >= limit) break;
  }
  return cards;
}

function toSkinCards(folder: string, skins: DesktopLocalSkinSummary[], keyword: string, limit = 6): MascotLocalSkinCard[] {
  const kw = keyword.trim().toLowerCase();
  const filtered = kw
    ? skins.filter(
        (s) =>
          s.name.toLowerCase().includes(kw) ||
          s.folderName.toLowerCase().includes(kw) ||
          s.author.toLowerCase().includes(kw),
      )
    : skins;
  return filtered.slice(0, limit).map((s) => ({
    folder,
    key: s.key,
    name: s.name || s.folderName,
    author: s.author || '',
    soundCount: s.soundCount,
  }));
}

export async function runDesktopQuickAction(
  kind: MascotDesktopQuickAction['kind'],
  opts: { songsFolder: string; skinsFolder: string },
): Promise<void> {
  if (kind === 'open-beatmaps') {
    useStore.getState().setView('beatmaps');
    return;
  }
  if (kind === 'open-settings') {
    useStore.getState().setView('settings');
    return;
  }
  if (kind === 'check-update') {
    await checkForAppUpdate({ silent: false });
    return;
  }
  if (kind === 'open-songs') {
    if (!opts.songsFolder) {
      toast.info('还没配置 osu! Songs 目录，先去设置里选一下。');
      useStore.getState().setView('settings');
      return;
    }
    await openLocalFolder(opts.songsFolder);
    return;
  }
  if (kind === 'open-skins') {
    if (!opts.skinsFolder) {
      toast.info('还没配置 osu! Skins 目录，先去设置里选一下。');
      useStore.getState().setView('settings');
      return;
    }
    await openLocalFolder(opts.skinsFolder);
    return;
  }
  if (kind === 'open-hitsound') {
    await openLocalFolder('__hitsound__');
    return;
  }
  await openLocalFolder();
}

export async function openLocalBeatmapCardInEditor(card: MascotLocalBeatmapCard): Promise<void> {
  try {
    const payload = await openLocalBeatmapInEditor(card.path);
    const openNow = () => {
      useStore.setState({ view: 'editor', modQueueOsuId: null, changelogTargetId: null });
      emitDesktopHostMessage({
        type: 'importLocalFile',
        url: payload.url,
        filename: payload.filename,
        ...(payload.preferredDifficulty ? { preferredDifficulty: payload.preferredDifficulty } : {}),
        ...(payload.localFolderPath ? { localFolderPath: payload.localFolderPath } : {}),
        ...(payload.localSourceFolder ? { localSourceFolder: payload.localSourceFolder, sourceGeneration: payload.sourceGeneration } : {}),
      });
      toast.success(`正在打开「${card.title} [${card.version}]」`);
    };
    if (useStore.getState().view === 'editor') openNow();
    else requestLeave(openNow);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '打开本地谱面失败');
  }
}

export async function applyLocalSkinCard(card: MascotLocalSkinCard): Promise<void> {
  try {
    await customSkinActions.activateDesktopLocalSkin(card.folder, card.key);
    toast.success(`已切换本地皮肤「${card.name}」`);
  } catch (err) {
    toast.error(err instanceof Error ? err.message : '切换本地皮肤失败');
  }
}

/**
 * 桌面客户端专属本地指令拦截器：
 * - 打开 Songs / Skins / Hitsound / 本地保存文件夹
 * - 检查客户端更新
 * - 搜索并直达打开本地 Songs 谱面
 * - 搜索并一键切换本地 osu! 皮肤
 * - 离线/本地缓存音效搜索
 */
export async function tryHandleDesktopNativeCommand(
  message: string,
  opts: {
    currentUserId: number | null;
    currentView: View;
    songsFolder: string;
    skinsFolder: string;
  },
): Promise<DesktopMascotOutcome> {
  const clean = message.trim();
  if (!clean) return { handledLocally: false };

  // 编辑器内若为改写 .osu 谱面意图，直接交给云端编辑器工作流处理，不被本机搜索拦截
  if (
    opts.currentView === 'editor' &&
    /(?:对齐|同步|复制|修改|改一下|优化|重排|拉直|圆弧|滑条|物件|圆圈|转盘|删除|新增|添加|移动|旋转|缩放|翻转|颜色|tag|标签|来源|source|metadata|背景|间距|距离吸附|修一下|修复|绿线|红线|脱拍|节拍|snap|sv|bpm|kiai)/i.test(
      clean,
    )
  ) {
    return { handledLocally: false };
  }

  // 1. 打开本地目录
  if (
    /(?:打开|进|去|看).{0,8}(?:songs|谱面文件夹|谱面目录|skins|皮肤文件夹|皮肤目录|hitsound|音效缓存|音效目录|本地保存|保存目录)/i.test(
      clean,
    )
  ) {
    if (/skins|皮肤/i.test(clean)) {
      if (!opts.skinsFolder) {
        return {
          handledLocally: true,
          reply: '还没设置 Skins 目录呢，先去 [客户端设置](/settings) 选一下。',
          mood: 'speechless',
          sweat: true,
          quickActions: [{ id: 'go-settings', label: '去客户端设置', kind: 'open-settings' }],
        };
      }
      try {
        await openLocalFolder(opts.skinsFolder);
        return {
          handledLocally: true,
          reply: '给你把本地 Skins 文件夹打开了。',
          mood: 'happy',
          quickActions: [{ id: 'open-skins', label: '再打开 Skins', kind: 'open-skins' }],
        };
      } catch (err) {
        return {
          handledLocally: true,
          reply: err instanceof Error ? `打开 Skins 文件夹失败：${err.message}` : '打开 Skins 文件夹失败，请检查路径是否有效。',
          mood: 'speechless',
          sweat: true,
          quickActions: [{ id: 'go-settings', label: '去客户端设置', kind: 'open-settings' }],
        };
      }
    }
    if (/hitsound|音效/i.test(clean)) {
      try {
        await openLocalFolder('__hitsound__');
        return {
          handledLocally: true,
          reply: '本地 Hitsound 缓存目录已经打开了。',
          mood: 'happy',
          quickActions: [{ id: 'open-hs', label: '打开 Hitsound 目录', kind: 'open-hitsound' }],
        };
      } catch (err) {
        return {
          handledLocally: true,
          reply: err instanceof Error ? `打开 Hitsound 目录失败：${err.message}` : '打开 Hitsound 目录失败。',
          mood: 'speechless',
          sweat: true,
        };
      }
    }
    if (/保存/i.test(clean)) {
      try {
        await openLocalFolder();
        return {
          handledLocally: true,
          reply: '本地导出保存目录打开好了。',
          mood: 'happy',
          quickActions: [{ id: 'open-saved', label: '打开保存目录', kind: 'open-saved' }],
        };
      } catch (err) {
        return {
          handledLocally: true,
          reply: err instanceof Error ? `打开保存目录失败：${err.message}` : '打开保存目录失败。',
          mood: 'speechless',
          sweat: true,
        };
      }
    }
    if (!opts.songsFolder) {
      return {
        handledLocally: true,
        reply: '你还没配置 osu! Songs 目录呢，先去 [客户端设置](/settings) 设好再开。',
        mood: 'speechless',
        sweat: true,
        quickActions: [{ id: 'go-settings', label: '去客户端设置', kind: 'open-settings' }],
      };
    }
    try {
      await openLocalFolder(opts.songsFolder);
      return {
        handledLocally: true,
        reply: '给你把 osu! Songs 文件夹打开了。',
        mood: 'happy',
        quickActions: [{ id: 'open-songs', label: '再打开 Songs', kind: 'open-songs' }],
      };
    } catch (err) {
      return {
        handledLocally: true,
        reply: err instanceof Error ? `打开 Songs 文件夹失败：${err.message}` : '打开 Songs 文件夹失败，请检查路径是否有效。',
        mood: 'speechless',
        sweat: true,
        quickActions: [{ id: 'go-settings', label: '去客户端设置', kind: 'open-settings' }],
      };
    }
  }

  // 2. 检查客户端更新
  if (/(?:检查|查一下|看看|有没有).{0,6}(?:更新|新版本|升级)/.test(clean)) {
    void checkForAppUpdate({ silent: false });
    return {
      handledLocally: true,
      reply: '帮你查一下客户端有没有新版本，结果会弹出来。',
      mood: 'normal',
      quickActions: [{ id: 'chk-upd', label: '再查一次更新', kind: 'check-update' }],
    };
  }

  // 3. 本地 osu! 皮肤搜索 / 切换
  if (/(?:本地皮肤|换皮肤|切换皮肤|切皮肤|查皮肤|有哪些皮肤|皮肤列表|用.*皮肤)/.test(clean)) {
    try {
      const skinRes = await fetchDesktopLocalSkins();
      if (!skinRes.folder || !skinRes.exists) {
        return {
          handledLocally: true,
          reply: '没检测到本地 Skins 目录，先去 [客户端设置](/settings) 配置好路径吧。',
          mood: 'speechless',
          sweat: true,
          quickActions: [{ id: 'go-settings', label: '去客户端设置', kind: 'open-settings' }],
        };
      }
      const kw = stripSearchFiller(clean);
      const cards = toSkinCards(skinRes.folder, skinRes.skins, kw);
      if (cards.length === 0) {
        return {
          handledLocally: true,
          reply: kw ? `本地皮肤里没找到「${kw}」。` : '本地 Skins 目录里暂时没扫到可用皮肤。',
          mood: 'speechless',
          sweat: true,
          quickActions: [{ id: 'open-skins', label: '打开 Skins 文件夹', kind: 'open-skins' }],
        };
      }
      const activeName = loadActiveLocalSkinRef()?.name;
      return {
        handledLocally: true,
        reply: `找到 ${cards.length} 套本地皮肤${activeName ? `（当前在用「${activeName}」）` : ''}，点下面卡片就能直接切给编辑器。`,
        mood: 'happy',
        localSkins: cards,
      };
    } catch {
      return {
        handledLocally: true,
        reply: '读取本地皮肤失败，确认一下 Skins 目录还在不在吧。',
        mood: 'speechless',
        sweat: true,
        quickActions: [{ id: 'go-settings', label: '检查设置', kind: 'open-settings' }],
      };
    }
  }

  // 4. 离线 / 本地缓存找音效（放在泛化本地搜图之前，避免「找本地音效 军鼓」被谱面规则误截）
  if (/(?:离线|本地缓存|本地音效|本地找音效)|(?:找|搜).{0,4}本地.{0,4}(?:音效|采样)/.test(clean)) {
    const sounds = searchDesktopLocalSounds(clean, opts.currentUserId);
    if (sounds.length === 0) {
      return {
        handledLocally: true,
        reply: '本地缓存和离线官库里没搜到匹配的音效。',
        mood: 'speechless',
        sweat: true,
        quickActions: [{ id: 'open-hs', label: '打开 Hitsound 目录', kind: 'open-hitsound' }],
      };
    }
    return {
      handledLocally: true,
      reply: `从本地缓存和离线库里翻到 ${sounds.length} 条音效，直接试听${opts.currentView === 'editor' ? '或拖进编辑区' : ''}就行。`,
      mood: 'happy',
      sounds,
    };
  }

  // 5. 本地 Songs 谱面搜索（显式提到本地/Songs，或者正在本地谱面库页面找图）
  const explicitLocalMapQuery =
    /(?:本地|songs|已安装|电脑里).{0,10}(?:谱面|图|歌|曲)|(?:找|搜|打开).{0,4}本地/.test(clean) ||
    (opts.currentView === 'beatmaps' && /(?:找|搜|打开|有没有).{1,30}/.test(clean) && !/音效|声音/.test(clean));
  if (explicitLocalMapQuery) {
    if (!opts.songsFolder) {
      return {
        handledLocally: true,
        reply: '你还没配置 osu! Songs 目录呢，先去 [客户端设置](/settings) 填好路径才能搜本地图。',
        mood: 'speechless',
        sweat: true,
        quickActions: [{ id: 'go-settings', label: '去设置 Songs 目录', kind: 'open-settings' }],
      };
    }
    const kw = stripSearchFiller(clean);
    try {
      const cards = await searchLocalBeatmapCards(opts.songsFolder, kw);
      if (cards.length === 0) {
        return {
          handledLocally: true,
          reply: kw
            ? `本地 Songs 索引里没找到「${kw}」，可以先去 [本地谱面库](/beatmaps) 确认扫描是否完成。`
            : '本地 Songs 索引里暂时还没图，去 [本地谱面库](/beatmaps) 扫一下吧。',
          mood: 'speechless',
          sweat: true,
          quickActions: [{ id: 'go-beatmaps', label: '去本地谱面库', kind: 'open-beatmaps' }],
        };
      }
      return {
        handledLocally: true,
        reply: kw ? `从本地 Songs 里翻到 ${cards.length} 张相关谱面，点一下就能进编辑器打开。` : `顺手列出最近几张本地谱面，点哪张都能直接进编辑器。`,
        mood: 'happy',
        localBeatmaps: cards,
      };
    } catch {
      return {
        handledLocally: true,
        reply: '本地谱面索引还没扫描完，先去 [本地谱面库](/beatmaps) 等它扫一下再搜。',
        mood: 'speechless',
        sweat: true,
        quickActions: [{ id: 'go-beatmaps', label: '打开本地谱面库', kind: 'open-beatmaps' }],
      };
    }
  }

  return { handledLocally: false };
}

/** 当云端 /api/mascot/chat 不可达（断网、超时或尚未部署）时，在客户端本地提供离线降级能力。 */
export async function runDesktopOfflineFallback(
  message: string,
  opts: {
    currentUserId: number | null;
    currentView: View;
    songsFolder: string;
    editorIssues: readonly MascotBeatmapIssue[];
    currentDifficulty?: string;
  },
): Promise<DesktopMascotOutcome> {
  const clean = message.trim();

  // 先尝试本地音效搜索
  const sounds = searchDesktopLocalSounds(clean, opts.currentUserId);
  if (sounds.length > 0 && /音效|采样|打击|鼓|琴|吉他|提琴|taiko|kick|snare|clap|whistle|finish|piano|soft|normal/i.test(clean)) {
    return {
      handledLocally: true,
      reply: `云端现在连不上，先从本机缓存和离线库给你挑了 ${sounds.length} 条相关音效。`,
      mood: 'normal',
      sounds,
    };
  }

  // 再尝试本地谱面库搜索
  if (opts.songsFolder && !/你好|在吗|干嘛|早|晚安/.test(clean)) {
    const kw = stripSearchFiller(clean);
    if (kw.length >= 2) {
      try {
        const localBeatmaps = await searchLocalBeatmapCards(opts.songsFolder, kw, 4);
        if (localBeatmaps.length > 0) {
          return {
            handledLocally: true,
            reply: `云端暂时离线，顺手在本地 Songs 里帮你找到 ${localBeatmaps.length} 张谱面。`,
            mood: 'normal',
            localBeatmaps,
          };
        }
      } catch {
        /* ignore offline index error */
      }
    }
  }

  // 编辑器里若在问当前地图文件/RC/MV问题，直接读取当前图集文件与 inspector 结果回复
  if (
    opts.currentView === 'editor' &&
    /(?:文件|有哪些|列表|码率|分辨率|背景|难度|rc|mv|mapsetverifier|审图|过审|静音|检查|问题|绿线|红线|重叠|超屏|跳)/i.test(clean)
  ) {
    const mapset = await readEditorMapsetSnapshotForMascot(clean).catch(() => null);
    if (mapset && /(?:文件|有哪些|列表|码率|分辨率|背景|难度|rc|mv|mapsetverifier|审图|过审|静音)/i.test(clean)) {
      const fileLines = mapset.files
        .slice(0, 8)
        .map((f) => `- ${f.filename} (${f.kind}${f.bitrateKbps ? `, ${f.bitrateKbps}kbps` : ''}${f.width && f.height ? `, ${f.width}×${f.height}` : ''}${f.isSilent ? ', 静音' : ''})`)
        .join('\n');
      const obsText = mapset.observations.length > 0 ? `\n快速发现：\n- ${mapset.observations.slice(0, 4).join('\n- ')}` : '';
      return {
        handledLocally: true,
        reply: `离线已读取当前图集（${mapset.difficultyCount} 个难度 / ${mapset.totalFileCount} 个文件）：\n${fileLines}${obsText}`,
        mood: mapset.observations.length > 0 ? 'speechless' : 'normal',
        sweat: mapset.observations.length > 0,
      };
    }
    const diffPrefix = opts.currentDifficulty ? `当前难度「${opts.currentDifficulty}」` : '当前谱面';
    if (opts.editorIssues.length > 0) {
      return {
        handledLocally: true,
        reply: `离线已自检${diffPrefix}：${opts.editorIssues.map((i) => i.summary).join('；')}`,
        mood: 'speechless',
        sweat: true,
      };
    }
    return {
      handledLocally: true,
      reply: `${diffPrefix}我本地自检了一遍，没发现绿线重叠、超屏或叠物问题。`,
      mood: 'happy',
    };
  }

  return {
    handledLocally: true,
    reply: '现在连不上云端对话服务（可能是离线或后端尚未发布最新版）。不过你可以直接问我找本机 Songs 谱面、换本地皮肤、搜离线音效，或者点下面快捷按钮。',
    mood: 'speechless',
    sweat: true,
    quickActions: [
      ...(opts.songsFolder
        ? [{ id: 'go-bml', label: '本地谱面库', kind: 'open-beatmaps' as const }]
        : [{ id: 'go-set', label: '设置 Songs 路径', kind: 'open-settings' as const }]),
      { id: 'open-hs', label: 'Hitsound 文件夹', kind: 'open-hitsound' },
    ],
  };
}
