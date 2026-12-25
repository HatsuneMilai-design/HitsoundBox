import type {
  MascotBeatmapIssue,
  MascotMood,
  MascotSoundEvent,
  MascotViewName,
} from './mascotTypes';

export type MascotFrame =
  | 'closed'
  | 'talk'
  | 'happy'
  | 'side'
  | 'blink'
  | 'lifted-idle'
  | 'lifted-side'
  | 'lifted-talk'
  | 'lifted-blink';

export interface MascotFrameParams {
  speaking: boolean;
  mood: MascotMood;
  blinking: boolean;
  loading: boolean;
  holdExpression: boolean;
  dragging?: boolean;
  liftedGlance?: boolean;
}

export function resolveMascotFrame({
  speaking,
  mood,
  blinking,
  loading,
  holdExpression,
  dragging = false,
  liftedGlance = false,
}: MascotFrameParams): MascotFrame {
  if (dragging) {
    if (loading) return 'lifted-blink';
    if ((speaking || holdExpression) && (mood === 'shy' || mood === 'speechless')) {
      return 'lifted-side';
    }
    if (speaking) return 'lifted-talk';
    if (blinking) return 'lifted-blink';
    if (liftedGlance) return 'lifted-side';
    return 'lifted-idle';
  }
  if (loading) return 'blink';
  if (speaking || holdExpression) {
    if (mood === 'shy' || mood === 'speechless') return 'side';
    if (mood === 'happy') return 'happy';
    if (speaking) return 'talk';
  }
  if (blinking) return 'blink';
  return 'closed';
}

export interface MascotLineResult {
  text: string;
  mood: MascotMood;
  sweat?: boolean;
}

export interface MascotPresetLine extends MascotLineResult {
  views?: MascotViewName[];
  followUp?: MascotLineResult;
}

export const MASCOT_NAME_ORIGIN_CHANCE = 0.03;

export const MASCOT_NAME_ORIGIN_EASTER_EGG: MascotPresetLine = {
  text: '我曾经的名字叫【去】，也是现在十云这个名字的由来。',
  mood: 'normal',
  followUp: {
    text: '......我也不知道给我起名的人咋想的。',
    mood: 'speechless',
    sweat: true,
  },
};

export const MASCOT_PRESET_LINES: readonly MascotPresetLine[] = [
  { text: '嗯。', mood: 'normal' },
  { text: '在。', mood: 'normal' },
  { text: '……别乱戳。', mood: 'shy' },
  { text: '再戳我就要躲了。', mood: 'shy' },
  { text: '吵死了。', mood: 'speechless', sweat: true },
  { text: '……你看我干嘛。', mood: 'shy' },
  { text: '有事右键打开对话。', mood: 'normal' },
  { text: '拖我可以挪地方，右键还能调大小。', mood: 'normal' },
  { text: '去打图。', mood: 'normal' },
  { text: 'Hitsound 别堆太满，耳朵会抗议的。', mood: 'speechless', sweat: true },
  { text: '监听音量记得调小点，别吓着自己。', mood: 'normal' },
  { text: '今天挑到顺耳的声音了吗？', mood: 'happy' },
  { text: '……行吧，今天心情勉强不错。', mood: 'happy' },
  { text: '配色还行，比我发夹差一点。', mood: 'happy' },
  { text: '……稍微有点发呆了。', mood: 'normal' },
  { text: '别盯着我的呆毛看。', mood: 'shy' },
  { text: '官方库在最上面。', mood: 'normal', views: ['library'] },
  { text: '想找人或找图，打开对话直接问我就行。', mood: 'normal', views: ['library'] },
  { text: '这页能挂你喜欢的图给别人看。', mood: 'normal', views: ['profile'] },
  { text: '音高和声像别拉太极端，会穿帮。', mood: 'speechless', sweat: true, views: ['workshop'] },
  { text: '混音前记得看看峰值余量。', mood: 'happy', views: ['workshop'] },
  { text: '投过图了？别光顾着等，去看看反馈。', mood: 'normal', views: ['modqueue'] },
  { text: '又添了新东西，要看吗？', mood: 'happy', views: ['changelog'] },
  { text: '桌面端能直接往本地谱面文件夹写音。', mood: 'happy', views: ['download'] },
  { text: '作图别走神，我在旁边看着呢。', mood: 'normal', views: ['editor'] },
  { text: '红绿线和物件位置乱了我会提醒你的。', mood: 'happy', views: ['editor'] },
  { text: '批量同步或对齐节拍去「功能 → 图集工具与自检」更快。', mood: 'normal', views: ['editor'] },
];

export function pickRandomMascotLine(
  view: MascotViewName,
  lastText: string | null,
  rand: () => number = Math.random,
): MascotPresetLine {
  const easterEggBlocked =
    lastText === MASCOT_NAME_ORIGIN_EASTER_EGG.text ||
    lastText === MASCOT_NAME_ORIGIN_EASTER_EGG.followUp?.text;
  if (!easterEggBlocked && rand() < MASCOT_NAME_ORIGIN_CHANCE) {
    return MASCOT_NAME_ORIGIN_EASTER_EGG;
  }
  const pool = MASCOT_PRESET_LINES.filter((line) => !line.views || line.views.includes(view));
  const candidates = pool.filter((line) => line.text !== lastText);
  const source = candidates.length > 0 ? candidates : pool;
  const idx = Math.min(source.length - 1, Math.floor(rand() * source.length));
  return source[idx] ?? MASCOT_PRESET_LINES[0];
}

function parseUtcMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const normalized = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

export interface VisitGreetingResult extends MascotLineResult {
  absenceDays: number | null;
}

export function pickVisitGreeting(params: {
  username?: string | null;
  previousSeenAt?: string | null;
  lastLocalVisitMs?: number | null;
  nowMs?: number;
  localHour?: number;
  isGuest: boolean;
  platform?: 'web' | 'desktop';
}): VisitGreetingResult | null {
  const nowMs = params.nowMs ?? Date.now();
  const hour = params.localHour ?? new Date(nowMs).getHours();
  const prevMs = !params.isGuest ? parseUtcMs(params.previousSeenAt) : params.lastLocalVisitMs ?? null;
  const name = params.username?.trim() ? params.username.trim() : '';
  const isDesktop = params.platform === 'desktop';

  if (prevMs === null) {
    if (!params.isGuest && name) {
      return {
        text: isDesktop
          ? `……${name}？第一次打开客户端？有事直接叫我。`
          : `……${name}？第一次来？有事直接叫我。`,
        mood: 'happy',
        absenceDays: null,
      };
    }
    if (hour >= 0 && hour < 5) {
      return {
        text: '凌晨还在逛……注意休息，别熬坏耳朵了。',
        mood: 'speechless',
        sweat: true,
        absenceDays: null,
      };
    }
    return null;
  }

  const diffMs = Math.max(0, nowMs - prevMs);
  const absenceDays = Math.floor(diffMs / 86_400_000);

  if (absenceDays >= 30) {
    return {
      text: name
        ? isDesktop
          ? `……${name}，都过去 ${absenceDays} 天了，我还以为你早把客户端卸载了。`
          : `……${name}，都过去 ${absenceDays} 天了，我还以为你早忘了这地方。`
        : `……隔了 ${absenceDays} 天才出现，我还以为你把我忘了。`,
      mood: 'shy',
      absenceDays,
    };
  }
  if (absenceDays >= 7) {
    return {
      text: name
        ? `哟，${name}，失踪了 ${absenceDays} 天终于肯上线了？`
        : `哟，失踪人口终于冒头了？隔了 ${absenceDays} 天呢。`,
      mood: 'speechless',
      sweat: true,
      absenceDays,
    };
  }
  if (absenceDays >= 3) {
    return {
      text: isDesktop
        ? `隔了 ${absenceDays} 天才来……本地谱面没落灰吧？`
        : `隔了 ${absenceDays} 天才来……耳朵没生锈吧？`,
      mood: 'happy',
      absenceDays,
    };
  }

  if (hour >= 0 && hour < 5) {
    return {
      text: '这么晚还没睡……还在折腾 Hitsound？',
      mood: 'speechless',
      sweat: true,
      absenceDays,
    };
  }
  return null;
}

const SOUND_BANTER_RULES: readonly { pattern: RegExp; lines: readonly MascotLineResult[] }[] = [
  {
    pattern: /kick|bass|bd|low/i,
    lines: [
      { text: '这底鼓挺闷实啊，重拍应该很稳。', mood: 'happy' },
      { text: '低频这么厚，音量小心别盖过主旋律。', mood: 'normal' },
    ],
  },
  {
    pattern: /clap/i,
    lines: [
      { text: '选了拍手音，这是要配强拍？', mood: 'normal' },
      { text: '清脆的 clap 配白点挺舒服的。', mood: 'happy' },
    ],
  },
  {
    pattern: /whistle|flute/i,
    lines: [
      { text: '哨声……别配太多，不然听久了耳朵发尖。', mood: 'speechless', sweat: true },
      { text: '带点高亮的 whistle，长条结尾用着不错。', mood: 'happy' },
    ],
  },
  {
    pattern: /finish|crash|cymbal|gong/i,
    lines: [
      { text: '大镲声，副歌进段要炸场了？', mood: 'happy' },
      { text: '这声 finish 存在感好强……记得控制音量。', mood: 'speechless', sweat: true },
    ],
  },
  {
    pattern: /snare|rim|drum/i,
    lines: [
      { text: '军鼓味挺正，鼓点密度高的图很吃这个。', mood: 'happy' },
      { text: 'drum 组选得蛮干脆的。', mood: 'normal' },
    ],
  },
  {
    pattern: /bell|chime|triangle|spark/i,
    lines: [
      { text: '叮铃铃的，挺适合空灵一点的段落。', mood: 'happy' },
      { text: '这种清亮小铃声我倒是不讨厌……', mood: 'shy' },
    ],
  },
  {
    pattern: /piano|guitar|violin|harp|synth/i,
    lines: [
      { text: '带音高的乐器采样，注意和原曲调性合不合哦。', mood: 'normal' },
      { text: '拿旋律采样做打击音，挺讲究的嘛。', mood: 'happy' },
    ],
  },
  {
    pattern: /soft/i,
    lines: [
      { text: 'soft 组啊，柔和点听着不累。', mood: 'normal' },
      { text: '静段切 soft 确实稳妥。', mood: 'happy' },
    ],
  },
  {
    pattern: /meow|cat|nya|scream|meme|gun|glass|boom|water|rain/i,
    lines: [
      { text: '……你选的这是什么奇怪音效？', mood: 'speechless', sweat: true },
      { text: '认真的？确定要把这个放进图里？', mood: 'speechless', sweat: true },
    ],
  },
];

const FALLBACK_SOUND_BANTER: readonly MascotLineResult[] = [
  { text: '这个音色……还行。', mood: 'normal' },
  { text: '挺挑的嘛，再多试几个看看。', mood: 'happy' },
  { text: '……别盯着音效名发呆，好不好听自己放进时间轴试试。', mood: 'normal' },
  { text: '这个听着有点意思。', mood: 'happy' },
];

export function pickSoundBanter(
  event: MascotSoundEvent,
  rand: () => number = Math.random,
): MascotLineResult {
  const haystack = `${event.name} ${event.category ?? ''}`.trim();
  for (const rule of SOUND_BANTER_RULES) {
    if (rule.pattern.test(haystack)) {
      const idx = Math.min(rule.lines.length - 1, Math.floor(rand() * rule.lines.length));
      return rule.lines[idx];
    }
  }
  const idx = Math.min(FALLBACK_SOUND_BANTER.length - 1, Math.floor(rand() * FALLBACK_SOUND_BANTER.length));
  return FALLBACK_SOUND_BANTER[idx];
}

export function pickBeatmapIssueLine(issue: MascotBeatmapIssue): MascotLineResult {
  switch (issue.kind) {
    case 'overlapping-green-lines':
      return {
        text: `喂，有 ${issue.count} 处绿线时间叠在一起了，去「图集工具与自检」能一键清理。`,
        mood: 'speechless',
        sweat: true,
      };
    case 'offscreen-objects':
      return {
        text: `有 ${issue.count} 个物件跑出 4:3 屏幕外了……不去拽回来吗？`,
        mood: 'speechless',
        sweat: true,
      };
    case 'overlapping-objects':
      return {
        text: `发现 ${issue.count} 处物件几乎叠在同一个时间位置，是不是多点了一下？`,
        mood: 'speechless',
        sweat: true,
      };
    case 'missing-red-line':
      return {
        text: issue.summary.includes('前面')
          ? '绿线跑到首条红线前面去了，基准 BPM 还没定好呢。'
          : '这图连第一条红线都还没有，先定好基准拍子吧。',
        mood: 'speechless',
        sweat: true,
      };
    case 'unsnapped-objects':
      return {
        text: `有 ${issue.count} 处物件或滑条尾没对齐节拍线，去「图集工具与自检」能一键对齐。`,
        mood: 'speechless',
        sweat: true,
      };
  }
}
