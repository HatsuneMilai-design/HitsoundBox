> ⚠️ **2026-10-08 更正（效力高于下文）**：本文「Chrome decodeAudioData 只裁 tag 值 576、少裁 529」**结论有误**——
> canary 对照组（tag delay/padding 清零）本身仍被 FFmpeg 按 decoder delay 裁掉 529 样本（解码长度 = 帧数×1152 − 529），
> 正常解码长度 = 帧数×1152 − 1105，即 Chrome 起点共裁 1105 = LAME 惯例，与 ppy 一致；MP3 解码不是偏移来源。
> 「物件比音频快」的真正根因是浏览器输出延迟未在画面层补偿，现行修复见 `src/editor/audio/heardClock.ts` 与 AGENTS.md「时间模型」。

# AUDIO_TIMELINE_SYNC_AUDIT.md — 物件时间轴比音频快：根因审计与修复

> ⚠️ **终版说明（2026-10-05，用户决策，效力高于本文全部方案）**：本文描述的
> 「MP3 canary 补裁 delay+529」修复**已按用户要求拆除**。终版时间模型 =
> **1:1 复刻 osu!edit**：.osu 毫秒时间（mapper 测好的 offset）= 音频文件位置 =
> 显示时间，音频原样解码播放（`decodeAudioData(slice(0))`），零补偿层、零音频修改。
> 本文保留作调查过程记录（其 onset 分析证据仍然有效）。

> 日期：2026-10-05。基线 HEAD `26df5c2`（1236 项测试全绿；dev server localhost:3000；
> 测试谱面 `public/tmp-phase9/MIMI - Slowly Night.osz`）。
> 症状（用户断言）：**物件/标记在播放中领先音频内容**（截图：播放头竖线左侧空白、
> 物件与波形瞬态都在右侧）。
> 结论先行：**根因 = MP3 解码起点比 ppy/LAME 惯例晚 529 样本（12.0ms）**——
> Chrome `decodeAudioData` 对 Xing/Info tag 只裁 encoder delay（tag 值 576），
> 不裁 MP3 解码器 priming（528+1=529）；ppy/BASS/LAME 惯例的歌曲起点 = delay+529。
> 修复 = 解码后按 canary 实测差额补裁至 delay+529（只动音频起点，谱面时间零改动）。
> 修后实测：物件↔瞬态偏差 +16.0→+6.0ms（乐器起振量级），三层像素 gap 收敛，不漂移。

## 1. 三个候选的测量与结论

### 候选 A：MP3 解码起点偏移 —— **坐实（根因）**

**① 元数据**：`audio.mp3`（.osz 内，与用户 osu!stable Songs 中文件 md5 相同）=
CBR 320kbps MPEG1 Layer III 44100Hz，ID3v2.4 + **Info tag**（fourcc "Info" @首帧），
encoder `Lavc57.33`，**delay=576 samples（13.06ms）、padding=0**、frames=6241。

**② Chrome 实际裁剪量（canary 双解码实测）**：把 tag 的 delay/padding 三字节清零
再解一次对比——原解码 = 清零解码**前移 576 样本**（逐样本平移校验），
即 Chrome 起点只裁 tag 值 576（LAME 文件对照组同样 576）；尾部按 padding 裁。
而 ppy/BASS/LAME 惯例的「歌曲样本 0」= 流第 **1105** 样本（576 encoder delay +
529 decoder priming；上轮审计 lamejs 裸帧实测 +25.05ms 正是 1105 的直接证据）。
**Chrome 少裁 529 ≈ 12.0ms → 音频整体晚于谱面 → 物件领先音频**。

**③ onset 对齐（1ms RMS 包络上升沿，12% 峰值阈值）**，645 物件全量：

| 谱面（编码器） | 修前 median | 修后 median | 样本数 |
| --- | ---: | ---: | ---: |
| MIMI（Lavc57.33） | **+16.00ms** | **+6.00ms** | 126/116 |
| CHO-DARI（Lavc57.34） | **+18.00ms** | **+8.62ms** | 213/192 |
| Yotsuya（LAME3.99r） | **+10.56ms** | **−1.00ms** | 51/47 |

三组独立谱面修前全部系统性偏晚、修后一致回落 ~10-12ms 并散布于 0 附近
（乐器起振 + mapper 公差量级）——排除「MIMI 谱面自身偏移」，坐实解码起点语义差。
MIMI 首个音符：数字静音至 488.6ms、起振 ~499.7ms（Chrome 576 裁剪时间轴）；
mapper 锚点 485 = 1105 裁剪时间轴下 ~487.7（起振前 2.7ms，符合软起振音符的
打拍位置），修后首个音符落到 ~487.7 ✓。

### 候选 B：VisualOffsetClock 补偿错位 —— **排除**

**① 时钟消费审计（代码走查）**：视觉层全部读 `visualClock`
（Playfield `EditorView.tsx:1072`、Timeline `:1120`、Overview `:1146`、
时间显示由 Playfield 帧回调驱动）；编辑/放置/hitsound 排程/滚轮/导出读原始
`clock`（ppy/sobe 分层语义，有意为之）。无混用。
**② 播放中逐帧补偿残余（DEV Offset 面板 `res` = heard−applied，getOutputTimestamp
独立估计）**：修前 3 轮 × 4 点（10/30/60/120s）= −5.6~+3.7ms，不随时间递增；
修后复测 res≈−0.1ms。浏览器上报 base+output=50ms 与 heardLag 实测一致（±5ms）。
**③ 暂停像素**：物件标记↔播放头 gap 恒 ≈0（见 §10 表）。补偿机制本身正确，
不是「物件快」的来源。

### 候选 C：波形层时间基准错 —— **排除**

波形 peaks 与物件/网格共用同一 `viewport.timeToX`（构造性一致；peaks 1ms 桶
从 buffer 0 起 = 谱面 0）。活体像素：waveRenderErr（波形瞬态左沿实测 x vs
包络上升沿预测 x）= +1.0/+4.2/−0.1/+2.7ms（像素沿检测粒度内），且 gapMarker
在 1.00×/2.00×/4.50× 三档缩放下恒定 ≈0（不随缩放变化）。波形与物件同基准。

## 2. 修复后时间模型（起点语义）

| 概念 | 定义 | 位置 |
| --- | --- | --- |
| 歌曲样本 0 | MP3 流第 `delay+529` 样本（ppy/LAME 惯例） | `audio/gaplessMp3.ts` |
| 解码 buffer | Chrome decodeAudioData（裁 tag 值 delay）→ **补裁差额至 delay+529** | `trackPlayer.ts load()` |
| Beatmap Time ≡ buffer 位置 | `AudioClock` 1:1（play/seek/rate 一次性 source 重锚，不变） | `audioClock.ts` |
| 播放头/视觉 | `visualClock` = 原始 − (base+output 延迟)×rate（仅播放中，不变） | `visualClock.ts` |
| 波形 | peaks 1ms 桶从（已补裁）buffer 0 起（不变，随 buffer 自动对齐） | `waveform.ts` |

canary 自适应任何浏览器行为：实测浏览器起点裁剪量 s（清零 tag 再解一次、
源采样率离线 context 下逐样本量平移），补裁 `max(0, delay+529−s)`；
s≥delay+529（浏览器已裁足）→ 不动，**绝不重复裁**；无 tag / delay=padding=0 /
无 OfflineAudioContext / canary 不确定 → 不动（保守）。

## 3. AudioLeadIn 处理点

仅解析（`osuParser.ts`）与导出回写（`osuWriter.ts`），播放链路 0 消费
（与 ppy/lazer 同语义；本谱面 AudioLeadIn=0）。**未参与、未改动。**

## 4. Offset 是否重复应用

否。输出延迟补偿（visualClock）= 读取侧纯函数一次（`visualClock.ts`，上轮修复）；
gapless 补裁 = 解码期一次性 buffer 裁剪一次（canary 保证不重复裁）。
两者作用域正交（解码起点 vs 输出延迟），无叠加。

## 5. 与 ppy 不一致处（修复前 → 修复后）

- 歌曲起点：Chrome decodeAudioData 裁 tag 值 576（**晚 ppy 529**）→ 修后 = delay+529（**一致**）。
- 输出延迟视觉补偿：上轮（`50547ff`）已与 sobe/ppy 分层语义一致，本次未动。
- 上轮审计的「带 Xing 头 → Chrome 样本级裁切」结论需要修正：Chrome 裁的是
  tag 值（576），并非 ppy 惯例的 delay+529（1105）——当时以编码器输入 WAV 为
  参照，未覆盖播放器侧惯例；本次以三组真实谱面 + canary 平移实测补齐。

## 6. 修改文件

| 文件 | 变更 |
| --- | --- |
| `src/editor/audio/gaplessMp3.ts` | **新增**。Xing/Info + LAME 风格 tag 解析（`parseGaplessMp3Info`）、canary 输入构造（`zeroGaplessTag`）、canary 平移测量（`measureCanaryShift`）、buffer 裁剪（`trimAudioBuffer`）、`decodeGaplessTrimmed`（canary 双解码 + 补裁至 delay+529；`MP3_DECODER_PRIMING_SAMPLES=529`）。 |
| `src/editor/audio/trackPlayer.ts` | `AudioContextLike` 增加可选 `createBuffer`；`TrackPlayerOptions` 增加 `offlineContextFactory`（生产 = 全局 OfflineAudioContext）；`load()` 走 `decodeGaplessTrimmed`；新增 `get gaplessTrimSamples()`（补裁量，DEV/测试观测）。 |
| `tests/editor/gaplessMp3.test.ts` | **新增 24 项**：解析 7、canary 输入 1、裁剪 2、decodeGaplessTrimmed 8（忽略 tag→裁 1105 / 只裁 576→补 529 / 已裁足→不动 / 仅尾部→起点仍补 / 无工厂→不动 / padding 裁尾 / 48k 比例）、TrackPlayer 接线 5、canary 行为矩阵。 |
| `public/tmp-phase9/*.html`（gitignore 内） | 诊断探针（sync/latency/tail/canary/align/gapless-verify/sync-drive 等），与既有 audio-probe*.html 同惯例留存。 |

未触碰（铁律）：`HitObject.time`/`TimingPoint.time`/BPM/SV/rate/AudioLeadIn 语义、
`visualClock.ts`/`audioClock.ts`/`waveform.ts`/scheduler/Sound Library/后端。

## 7. 修复前后实测数据

**暂停三层像素 gap（编辑器实测，4.50×，ppm=1.404；gapMarker = 物件标记 x −
预测 x；audioVsObj = 波形瞬态左沿 x − 物件标记 x，含 ~+2-5ms 像素沿检测偏置）**：

| 测点 | gapMarker 修前 | gapMarker 修后 | audioVsObj 修前 | audioVsObj 修后 |
| --- | --- | --- | --- | --- |
| ~9.2s（obj 9380） | +0.07~+0.39 / 滑条 −2.31 | +0.19~+0.50 / −2.20 | **+21.37ms** | **+9.26ms** |
| ~18.5s（obj 18624） | +0.35~+0.56 / −2.14 | +0.37~+0.59 / −2.12 | **+22.79ms** | **+10.68ms** |
| ~21.7s（obj 21415） | +0.21~+0.46 / −2.49 | −0.1~−0.6 / −2.82 | **+19.94ms** | **+7.48ms** |
| ~88.5s（obj 88915） | +0.27 / −2.44~−1.93 | +0.10~+0.42 / −2.17 | **+21.72ms** | **+10.33ms** |

- gapMarker 恒 ≈0（圆 ±0.6ms 内，滑条左沿 −2~−2.8ms 抗锯齿）：物件层渲染
  时间基准修前修后都正确；audioVsObj 全部 −11~−12ms 收敛（=529 priming），
  残余 = 乐器起振 + 像素沿偏置，且**不随时间递增**（9s→88s 一致）。
- 波形渲染时间基准 waveRenderErr 修后 = +1.0/+4.2/−0.1/+2.7ms ≈ 0。
- 曲首视觉（修后截图）：红线（485）与首物件、首音符瞬态基本重合（修前瞬态
  明显在物件右侧 ~20px）。

**播放中（DEV Offset 面板）**：res = −5.6~+3.7ms（修前 3 轮 × 10/30/60/120s）
→ res ≈ −0.1ms（修后 @136.7s），补偿无漂移；hitsound 排程/滑条循环正常
（hs:590、loop 0/91）。

**时长**：02:43.005（163005.146ms，Chrome 576 裁剪）→ **02:42.993**
（162993.146ms，补裁至 1105；差 12.0ms ✓）。

**门槛**：`npx vitest run` = 74 文件 **1260 项全绿**（基线 1236 + 新增 24）；
`npm run build` ✓；`npx eslint src/editor tests/editor` ✓。

## 8. 遗留 / 已知限制

1. 残余 ~+6-10ms（audioVsObj 像素口径）：乐器起振（软 attack 的 12% 上升沿
   晚于感知打拍点）+ 像素沿检测偏置；onset 口径残余 +6.0ms 同因。属感知阈值内，
   不再收紧（ppy 的 ±5ms mapper 公差量级）。
2. 无 Xing/Info tag 的 MP3（如 lamejs 裸帧）：无法得知 delay，不补裁（保守）。
   该情形全曲恒定 +25.05ms（上轮实测），稳定特征是「换 WAV 消失」；如需要，
   后续可加 DEV 面板提示（本期未实现）。
3. canary 需要 OfflineAudioContext（Chrome/Firefox/Safari 均有）；缺失环境
   自动跳过补裁（行为同修复前，不劣化）。
4. 补裁只对「歌曲轨」（TrackPlayer.load）；hitsound 样本链不动（ppy 对样本
   同样原样播放；且样本基本是 WAV）。
5. 浏览器差异靠 canary 自适应：实测任一浏览器起点裁剪量后补差额；未实测
   Firefox/Safari（理论覆盖：裁 0/576/1105 均收敛到 1105）。
6. 尾部 padding：浏览器完全忽略 tag 时按 padding 补裁（不影响同步）；浏览器
   已处理尾部（裁 padding 或自身 flush）→ 不动。
