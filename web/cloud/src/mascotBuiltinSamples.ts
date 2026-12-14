/**
 * mascotBuiltinSamples.ts — 站点随包内置静态音效的轻量检索索引。
 *
 * 包含三部分真实存在于 `public/samples/` 的静态音频：
 * 1. 官方 osu!stable 默认音效（`/samples/official/v2/...`）
 * 2. 内置乐器采样精选（钢琴 `upright-kw`、古典吉他 `classical-guitar`、电吉他 `black-green-guitars`、小提琴 `vsco-violin`）
 * 3. 内置真实鼓组精选（`black-pearl`、`red-zeppelin`、`gogodze`）
 *
 * 所有条目的 `entryKey` 与前端 `entryKeyUrl()` / `SoundEntryDragPayload` 完全兼容，
 * 可直接在气泡内试听，也可直接拖入编辑器加入谱面音效组。
 */
export interface MascotPlayableSound {
  filename: string;
  path: string;
  category: string;
  format: string;
  libraryId: number;
  libraryName: string;
  official: boolean;
  ownerName: string;
  entryKey: string;
  streamUrl: string;
  url: string;
}

interface BuiltinSoundSpec {
  sound: MascotPlayableSound;
  keywords: readonly string[];
}

function encodePathSegments(relPath: string): string {
  return relPath.split('/').map(encodeURIComponent).join('/');
}

function makeBuiltinItem(
  baseUrl: string,
  relPath: string,
  category: string,
  libraryName: string,
  url: string,
  keywords: readonly string[],
  official = true,
): BuiltinSoundSpec {
  const filename = relPath.split('/').pop() ?? relPath;
  const format = filename.split('.').pop()?.toLowerCase() ?? 'wav';
  return {
    sound: {
      filename,
      path: relPath,
      category,
      format,
      libraryId: 0,
      libraryName,
      official,
      ownerName: '',
      entryKey: `${baseUrl}|${relPath}`,
      streamUrl: `${baseUrl}/${encodePathSegments(relPath)}`,
      url,
    },
    keywords,
  };
}

const OFFICIAL_STABLE_SPECS: BuiltinSoundSpec[] = (
  [
    // Normal
    ['normal/hitnormal.wav', 'osu!stable官方音效/Normal/hitnormal', ['normal', '标准', '普通', 'hitnormal', '官方']],
    ['normal/hitwhistle.wav', 'osu!stable官方音效/Normal/hitwhistle', ['normal', '标准', '口哨', '哨声', 'whistle', 'hitwhistle']],
    ['normal/hitfinish.wav', 'osu!stable官方音效/Normal/hitfinish', ['normal', '标准', '大镲', '重音', 'finish', 'hitfinish', 'cymbal']],
    ['normal/hitclap.wav', 'osu!stable官方音效/Normal/hitclap', ['normal', '标准', '拍手', 'clap', 'hitclap']],
    ['normal/sliderslide.wav', 'osu!stable官方音效/Normal/sliderslide', ['normal', '标准', '滑条', 'slider', 'sliderslide']],
    ['normal/slidertick.wav', 'osu!stable官方音效/Normal/slidertick', ['normal', '标准', '滑条', 'slidertick', 'tick']],
    ['normal/sliderwhistle.wav', 'osu!stable官方音效/Normal/sliderwhistle', ['normal', '标准', '滑条', '口哨', 'sliderwhistle']],
    // Soft
    ['soft/hitnormal.wav', 'osu!stable官方音效/Soft/hitnormal', ['soft', '柔和', '轻柔', 'hitnormal']],
    ['soft/hitwhistle.wav', 'osu!stable官方音效/Soft/hitwhistle', ['soft', '柔和', '口哨', 'whistle', 'hitwhistle']],
    ['soft/hitfinish.wav', 'osu!stable官方音效/Soft/hitfinish', ['soft', '柔和', '大镲', '重音', 'finish', 'hitfinish']],
    ['soft/hitclap.wav', 'osu!stable官方音效/Soft/hitclap', ['soft', '柔和', '拍手', 'clap', 'hitclap']],
    ['soft/sliderslide.wav', 'osu!stable官方音效/Soft/sliderslide', ['soft', '柔和', '滑条', 'sliderslide']],
    ['soft/slidertick.wav', 'osu!stable官方音效/Soft/slidertick', ['soft', '柔和', '滑条', 'slidertick']],
    ['soft/sliderwhistle.wav', 'osu!stable官方音效/Soft/sliderwhistle', ['soft', '柔和', '滑条', '口哨', 'sliderwhistle']],
    // Drum
    ['drum/hitnormal.wav', 'osu!stable官方音效/Drum/hitnormal', ['drum', '鼓组', '底鼓', 'kick', 'hitnormal']],
    ['drum/hitwhistle.wav', 'osu!stable官方音效/Drum/hitwhistle', ['drum', '鼓组', '口哨', 'whistle', 'hitwhistle']],
    ['drum/hitfinish.wav', 'osu!stable官方音效/Drum/hitfinish', ['drum', '鼓组', '大镲', 'finish', 'hitfinish']],
    ['drum/hitclap.wav', 'osu!stable官方音效/Drum/hitclap', ['drum', '鼓组', '拍手', '军鼓', 'clap', 'snare', 'hitclap']],
    ['drum/sliderslide.wav', 'osu!stable官方音效/Drum/sliderslide', ['drum', '鼓组', '滑条', 'sliderslide']],
    ['drum/slidertick.wav', 'osu!stable官方音效/Drum/slidertick', ['drum', '鼓组', '滑条', 'slidertick']],
    ['drum/sliderwhistle.wav', 'osu!stable官方音效/Drum/sliderwhistle', ['drum', '鼓组', '滑条', '口哨', 'sliderwhistle']],
    // Taiko
    ['taiko/taiko-normal-hitnormal.wav', 'osu!stable官方音效/Taiko/normal-hitnormal', ['taiko', '太鼓', '和风', '日系', 'normal', 'hitnormal']],
    ['taiko/taiko-normal-hitwhistle.wav', 'osu!stable官方音效/Taiko/normal-hitwhistle', ['taiko', '太鼓', '和风', '日系', 'normal', '口哨', 'whistle']],
    ['taiko/taiko-normal-hitfinish.wav', 'osu!stable官方音效/Taiko/normal-hitfinish', ['taiko', '太鼓', '和风', '日系', 'normal', '大镲', 'finish']],
    ['taiko/taiko-normal-hitclap.wav', 'osu!stable官方音效/Taiko/normal-hitclap', ['taiko', '太鼓', '和风', '日系', 'normal', '拍手', 'clap']],
    ['taiko/taiko-soft-hitnormal.wav', 'osu!stable官方音效/Taiko/soft-hitnormal', ['taiko', '太鼓', '和风', '日系', 'soft', '柔和', 'hitnormal']],
    ['taiko/taiko-soft-hitwhistle.wav', 'osu!stable官方音效/Taiko/soft-hitwhistle', ['taiko', '太鼓', '和风', '日系', 'soft', '柔和', '口哨', 'whistle']],
    ['taiko/taiko-soft-hitfinish.wav', 'osu!stable官方音效/Taiko/soft-hitfinish', ['taiko', '太鼓', '和风', '日系', 'soft', '柔和', '大镲', 'finish']],
    ['taiko/taiko-soft-hitclap.wav', 'osu!stable官方音效/Taiko/soft-hitclap', ['taiko', '太鼓', '和风', '日系', 'soft', '柔和', '拍手', 'clap']],
    // Spinner
    ['spinner/spinnerspin.wav', 'osu!stable官方音效/Spinner/spinnerspin', ['spinner', '转盘', 'spinnerspin']],
    ['spinner/spinnerbonus.wav', 'osu!stable官方音效/Spinner/spinnerbonus', ['spinner', '转盘', '奖励', 'spinnerbonus']],
    // UI
    ['ui/menuback.wav', 'osu!stable官方音效/界面/menuback', ['ui', '界面', '菜单', '返回', 'menu', 'menuback']],
    ['ui/menuclick.wav', 'osu!stable官方音效/界面/menuclick', ['ui', '界面', '菜单', '点击', 'menu', 'click', 'menuclick']],
    ['ui/menuhit.wav', 'osu!stable官方音效/界面/menuhit', ['ui', '界面', '菜单', '确认', 'menu', 'menuhit']],
    // Countdown
    ['countdown/count.wav', 'osu!stable官方音效/倒计时/count', ['countdown', '倒计时', 'count']],
    ['countdown/count1s.wav', 'osu!stable官方音效/倒计时/count1s', ['countdown', '倒计时', 'count1s']],
    ['countdown/count2s.wav', 'osu!stable官方音效/倒计时/count2s', ['countdown', '倒计时', 'count2s']],
    ['countdown/count3s.wav', 'osu!stable官方音效/倒计时/count3s', ['countdown', '倒计时', 'count3s']],
    ['countdown/readys.wav', 'osu!stable官方音效/倒计时/readys', ['countdown', '倒计时', 'ready', 'readys']],
    ['countdown/gos.wav', 'osu!stable官方音效/倒计时/gos', ['countdown', '倒计时', 'go', 'gos']],
    // Other
    ['other/applause.mp3', 'osu!stable官方音效/其他/applause', ['other', '喝彩', '掌声', 'applause']],
    ['other/combobreak.mp3', 'osu!stable官方音效/其他/combobreak', ['other', '断连', 'miss', 'combobreak']],
    ['other/failsound.mp3', 'osu!stable官方音效/其他/failsound', ['other', '失败', 'fail', 'failsound']],
    ['other/sectionfail.mp3', 'osu!stable官方音效/其他/sectionfail', ['other', '失败', 'sectionfail']],
    ['other/sectionpass.mp3', 'osu!stable官方音效/其他/sectionpass', ['other', '通过', 'sectionpass']],
  ] as const
).map(([rel, category, keywords]) =>
  makeBuiltinItem('/samples/official/v2', rel, category, '官方音效库', `/?category=${encodeURIComponent(category)}`, keywords, true),
);

const BUILTIN_INSTRUMENT_SPECS: BuiltinSoundSpec[] = [
  // 内置立式钢琴 (Upright KW)
  ...(['C4vL.wav', 'A4vH.wav', 'A4vL.wav', 'C5vH.wav', 'C5vL.wav', 'A3vH.wav', 'A3vL.wav', 'B4vH.wav'] as const).map(
    (rel) =>
      makeBuiltinItem(
        '/samples/instruments/upright-kw',
        rel,
        rel.includes('vH') ? '钢琴强奏' : '钢琴弱奏',
        '内置乐器 · 钢琴 (Upright KW)',
        '/workshop',
        ['piano', '钢琴', '立式钢琴', '键盘', '琴键', '乐器', 'upright', rel.includes('vH') ? '强奏' : '弱奏', 'soft'],
      ),
  ),
  // 内置古典吉他 (Classical Guitar)
  ...(['C4.wav', 'D4.wav', 'E4.wav', 'G3.wav', 'A3.wav'] as const).map((rel) =>
    makeBuiltinItem(
      '/samples/instruments/classical-guitar',
      rel,
      '尼龙弦拨奏',
      '内置乐器 · 古典吉他',
      '/workshop',
      ['guitar', '吉他', '古典吉他', '木吉他', '尼龙弦', '拨弦', '乐器', 'classical'],
    ),
  ),
  // 内置电吉他 (Black & Green Guitars)
  ...(
    [
      ['black/ord/twang_g4_f_rr1.wav', 'Black · 拨弦'],
      ['black/stac/staccato_g4_rr1.wav', 'Black · 短音'],
      ['green/ord/twang_g4_f_rr1.wav', 'Green · 拨弦'],
      ['green/hammer/hammer_g4_rr1.wav', 'Green · hammer'],
    ] as const
  ).map(([rel, cat]) =>
    makeBuiltinItem(
      '/samples/instruments/black-green-guitars',
      rel,
      cat,
      '内置乐器 · 电吉他',
      '/workshop',
      ['guitar', '电吉他', '吉他', 'electric', '拨弦', '短音', '乐器'],
    ),
  ),
  // 内置小提琴 (VSCO Violin)
  ...(
    [
      ['Solo Violin/Arco Vib/LLVln_ArcoVib_A4_f.wav', '独奏 · 长弓颤音'],
      ['Solo Violin/Pizz/LLVln_Pizz_A4_f_RR1.wav', '独奏 · 拨奏'],
      ['Solo Violin/spic/LLVln_spic_G3_v1_rr1.wav', '独奏 · 跳弓'],
      ['Violin Section/Pizz/VlnEns_Pizz_A3_v1_rr1.wav', '小提琴组 · 拨奏'],
    ] as const
  ).map(([rel, cat]) =>
    makeBuiltinItem(
      '/samples/instruments/vsco-violin',
      rel,
      cat,
      '内置乐器 · 小提琴 (VSCO)',
      '/workshop',
      ['violin', '小提琴', '弦乐', 'string', '独奏', '拨奏', '跳弓', '乐器'],
    ),
  ),
];

const BUILTIN_DRUM_SPECS: BuiltinSoundSpec[] = [
  // Black Pearl
  ...(
    [
      ['36-Pearl-22-Kick-1.wav', '底鼓', ['kick', 'bass', '底鼓', '大鼓', '脚鼓', '低音鼓', 'drum', '鼓组']],
      ['38-Pearl-14-Snare-1.wav', '军鼓', ['snare', '军鼓', '小鼓', 'drum', '鼓组']],
      ['37-Pearl-14-SideStick-1.wav', '军鼓敲边', ['snare', 'sidestick', 'rim', '军鼓', '敲边', '小鼓']],
      ['39-HandClap-1.wav', '打击乐', ['clap', 'handclap', '拍手', '打击乐', 'hitclap']],
      ['41-Pearl-16-FloorTom-1.wav', '通鼓', ['tom', 'floortom', '通鼓', '桶鼓', '落地通鼓', 'drum']],
      ['45-Pearl-12-Tom-1.wav', '通鼓', ['tom', '通鼓', '桶鼓', 'drum']],
      ['42-Sabian-13-HatClosed-1.wav', '踩镲', ['hat', 'hihat', 'closedhat', '踩镲', '闭镲', 'cymbal']],
      ['46-Sabian-13-HatSemi-1.wav', '踩镲', ['hat', 'hihat', 'openhat', '踩镲', '开镲', 'cymbal']],
      ['49-SabianAA-16-Crash-1.wav', '镲片', ['crash', 'cymbal', 'finish', '大镲', '吊镲', '碎音镲', '镲片']],
      ['51-SabianAAX-20-Ride-1.wav', '镲片', ['ride', 'cymbal', '骑镲', '叮叮镲', '镲片']],
      ['54-Tambourine-1.wav', '打击乐', ['tambourine', '铃鼓', '摇铃', '铃铛', '打击乐']],
      ['56-Cowbell-1.wav', '打击乐', ['cowbell', 'bell', '牛铃', '铃铛', '打击乐']],
      ['35-JojoMayer-2-StickClick-1.wav', '打击乐', ['stick', 'click', '鼓棒', '打击乐']],
    ] as const
  ).map(([rel, cat, kws]) =>
    makeBuiltinItem('/samples/drums/black-pearl', rel, cat, '真实鼓组 · Black Pearl', '/workshop', kws),
  ),
  // Red Zeppelin
  ...(
    [
      ['36-Ludwig-26-Kick-1.wav', '底鼓', ['kick', 'bass', '底鼓', '大鼓', 'drum', '鼓组']],
      ['38-Ludwig-14-Snare-1.wav', '军鼓', ['snare', '军鼓', '小鼓', 'drum', '鼓组']],
      ['45-Ludwig-14-Tom-1.wav', '通鼓', ['tom', '通鼓', '桶鼓', 'drum']],
      ['49-Zildjian-20-Crash-1.wav', '镲片', ['crash', 'cymbal', 'finish', '大镲', '吊镲', '碎音镲', '镲片']],
    ] as const
  ).map(([rel, cat, kws]) =>
    makeBuiltinItem('/samples/drums/red-zeppelin', rel, cat, '真实鼓组 · Red Zeppelin', '/workshop', kws),
  ),
  // Gogodze
  ...(
    [
      ['front_mic/ks_vl1_rr1.wav', '底鼓', ['kick', '底鼓', '大鼓', 'drum', '鼓组']],
      ['front_mic/sc_vl1_rr1.wav', '军鼓', ['snare', '军鼓', '小鼓', 'drum', '鼓组']],
      ['front_mic/hc_vl1_rr1.wav', '踩镲', ['hat', 'hihat', 'closedhat', '踩镲', '闭镲']],
      ['front_mic/ho_vl1_rr1.wav', '踩镲', ['hat', 'hihat', 'openhat', '踩镲', '开镲']],
      ['front_mic/th_vl1_rr1.wav', '通鼓', ['tom', '通鼓', '桶鼓']],
    ] as const
  ).map(([rel, cat, kws]) =>
    makeBuiltinItem('/samples/drums/gogodze', rel, cat, '真实鼓组 · Gogodze', '/workshop', kws),
  ),
];

const ALL_BUILTIN_SPECS: readonly BuiltinSoundSpec[] = [
  ...OFFICIAL_STABLE_SPECS,
  ...BUILTIN_INSTRUMENT_SPECS,
  ...BUILTIN_DRUM_SPECS,
];

export const BUILTIN_MASCOT_SOUNDS: readonly MascotPlayableSound[] = ALL_BUILTIN_SPECS.map((s) => s.sound);

/** 在随包内置的官方音效、乐器与真实鼓组索引中检索匹配项（多关键词优先全命中，去重返回）。 */
export function searchBuiltinMascotSounds(queries: readonly string[], limit = 8): MascotPlayableSound[] {
  const cleaned = queries
    .map((q) => String(q ?? '').trim().toLowerCase())
    .filter(Boolean);
  if (cleaned.length === 0) return [];

  const scored: Array<{ sound: MascotPlayableSound; score: number; idx: number }> = [];
  const seen = new Set<string>();

  for (let idx = 0; idx < ALL_BUILTIN_SPECS.length; idx++) {
    const spec = ALL_BUILTIN_SPECS[idx];
    const haystack = [
      spec.sound.filename,
      spec.sound.path,
      spec.sound.category,
      spec.sound.libraryName,
      ...spec.keywords,
    ]
      .join(' ')
      .toLowerCase();

    let bestScore = 0;
    for (let qi = 0; qi < cleaned.length; qi++) {
      const tokens = cleaned[qi].split(/\s+/).filter(Boolean);
      if (tokens.length === 0) continue;
      let matchedTokens = 0;
      let exactKeywordHits = 0;
      for (const token of tokens) {
        if (haystack.includes(token)) {
          matchedTokens += 1;
          if (spec.keywords.some((kw) => kw.toLowerCase() === token) || spec.sound.filename.toLowerCase().includes(token)) {
            exactKeywordHits += 1;
          }
        }
      }
      if (matchedTokens === 0) continue;
      const allMatched = matchedTokens === tokens.length ? 100 : 0;
      const queryPriority = Math.max(0, 10 - qi * 2);
      const score = allMatched + matchedTokens * 15 + exactKeywordHits * 8 + queryPriority;
      if (score > bestScore) bestScore = score;
    }

    if (bestScore > 0 && !seen.has(spec.sound.entryKey)) {
      seen.add(spec.sound.entryKey);
      scored.push({ sound: spec.sound, score: bestScore, idx });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.slice(0, limit).map((item) => item.sound);
}
