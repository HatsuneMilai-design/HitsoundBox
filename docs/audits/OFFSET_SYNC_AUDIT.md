> ✅ **2026-10-08 更新**：本文的根因结论（Web Audio 输出延迟未在视觉层补偿）经复测成立，已以「可闻时钟」重新实施
> （`src/editor/audio/heardClock.ts`：getOutputTimestamp 实测优先、回退 base+output，另加主总线图内延迟；起播 / seek / 变速 / 暂停
> 均不跳动；音频与音效排程仍走原始时钟）。现行时间模型以 AGENTS.md「时间模型」为准。

# OFFSET_SYNC_AUDIT.md — Audio ↔ Beatmap 整体偏移（Offset/起始同步）审计与修复

> ⚠️ **终版说明（2026-10-05，用户决策，效力高于本文全部方案）**：本文描述的
> 「VisualOffsetClock 输出延迟补偿」修复**已按用户要求拆除**。终版时间模型 =
> **1:1 复刻 osu!edit**：.osu 毫秒时间 = 音频文件位置 = 显示时间，播放/编辑/排程/
> 显示全部共用同一个原始时钟 `TrackPlayer.clock`，零补偿层、零音频修改。
> 本文保留作调查过程记录（输出延迟实测数据仍然有效）。

> 日期：2026-10-05。基线 HEAD `072a6e4`（1149 项测试全绿）。
> 症状：播放谱面时音乐速度正常、物件相对节奏正常，但谱面整体相对音乐提前/延后。
> 范围约束：只修 Audio ↔ Beatmap 整体偏移；不动 BPM/SV/PlaybackRate/HitObject.time/其他功能。
> 本文件按 §十七 十项组织。结论先行：**根因 = Web Audio 输出延迟（本机实测 ~58–66ms）
> 未在视觉层补偿**，修复 = 视觉层改读「可闻位置」时钟（ppy/sobe 分层语义），
> 编辑/放置/hitsound 排程仍走原始时钟。修复后实测残余 |≤4.7ms|（目标 <10ms）。

## 1. ppy/osu 的时间机制（参考实现语义）

源码：`F:\AI\Kimi Code\Project\_research\osu`、`\_research\osu-framework`。

- **Beatmap Time ≡ Track（Audio）Time，恒 1:1**。谱面时间 0 = 音频缓冲 0，
  不存在任何「给音频加偏移」的通道。lazer 编辑器时钟
  `EditorClock`（osu.Game/Screens/Edit/EditorClock.cs:62）包装
  `FramedBeatmapClock(applyOffsets: true)`（osu.Game/Beatmaps/FramedBeatmapClock.cs）。
- `FramedBeatmapClock` 的偏移链：`interpolatedTrack → platformOffsetClock →
  userGlobalOffsetClock → userBeatmapOffsetClock`，每个 `FramedOffsetClock`/
  `OffsetCorrectionClock` 语义为 `CurrentTime = source.CurrentTime + Offset`
  （osu.Framework/Timing/FramedOffsetClock.cs:11）。**读取侧加法**，`Seek(position)`
  反向换算 `decoupledTrack.Seek(position − TotalAppliedOffset)`（FramedBeatmapClock.cs:222）——
  偏移只作用时钟读数，不进状态机。
- 平台偏移：Windows `WINDOWS_BASE_AUDIO_OFFSET = 15`（ms；BASS 与 stable 对齐的经验值，
  FramedBeatmapClock.cs:135），实验 WASAPI 再 −25。这是**设备/驱动特异的经验补偿**，
  与本修复的 Web Audio `baseLatency/outputLatency`（规范明确定义）同源不同值。
- `AudioLeadIn`：lazer 只解析/存储/回写（LegacyBeatmapDecoder.cs:256、
  LegacyBeatmapEncoder.cs:89、Beatmap.cs:123），**播放链路零消费者**
  （全仓 grep 仅见 converter/copy/一致性检查 CheckInconsistentSettings.cs:34）。
  stable 的 AudioLeadIn 语义是「首个物件前的引入静候时间」（开局倒数用），
  **不移动物件与音频的相对关系**。→ 谱面↔音频偏移语义上 AudioLeadIn 不该参与。
- 波形 20ms 惯例：`Editor.WAVEFORM_VISUAL_OFFSET = 20`（Editor.cs:80），
  `Timeline.cs:178` 把波形 drawable 左移 20ms（`waveform.X = −20/Track.Length`），
  只作用波形层、BASS 时代经验值；ppy 用固定常数而非实测延迟。

## 2. sobe 实现（编辑器分层参考）

源码：`F:\AI\Kimi Code\Project\_research\sobe`（OsuBeatmapEditor.Game/Screens/Edit/EditorScreen.cs）。

- 双时钟分层（EditorScreen.cs:328-336）：
  - `audioClock` = InterpolatingFramedClock（原始音频位置）——**Authoring（CurrentTime）
    与 hitsound 反馈走原始时钟**（注释原文：「Authoring (CurrentTime) and hitsound
    feedback stay on the raw audioClock」）；
  - `visualClock` = FramedOffsetClock(audioClock)，`visualClock.Offset =
    track.IsRunning ? settings.AudioOffset.Value : 0`（EditorScreen.cs:1865）——
    **偏移只在播放中应用，暂停恒 0**（编辑位置精确）；Playfield 渲染用 visualClock
    （EditorScreen.cs:933-934）。
- 用户 audioOffset 默认 0、范围 ±500ms（EditorSettings.cs:81）；sobe 不做自动
  输出延迟检测（桌面 BASS 延迟小且稳定，靠用户手动校）。Web 端延迟大（本机 ~60ms）
  且可由浏览器上报，故本项目用自动实测值替代手动值，分层语义照抄。

## 3. mosu 实现（Web 主时钟参考）

源码：`F:\AI\Kimi Code\Project\_research\mosu\src\audio\AudioEngine.ts`。

- `positionMs = startOffset + (ctx.currentTime − startCtxTime) × rate`（AudioEngine.ts:80），
  play/seek/rate = 一次性 source 重锚——与本项目 AudioClock 同构（本项目即按此模式实现）。
- **mosu 同样没有输出延迟补偿**（positionMs 直接喂渲染）。mosu 是简化参考，
  其未补偿不代表正确——本任务的用户症状正是这一模式的直接后果。

## 4. 当前项目原 Offset 逻辑（修复前）

时间模型定义点（修复前代码）：

| 概念 | 定义 | 位置 |
| --- | --- | --- |
| Audio Time | `ctx.currentTime×1000` 注入 `now()` | `src/editor/audio/trackPlayer.ts:117` |
| Beatmap(=clock) Time | `positionMs = anchorOffset + (now−anchorNow)×rate`；play/seek/rate = 一次性 source `start(0, offset)` 重锚 | `src/editor/audio/audioClock.ts:69,125-133` |
| Timeline Time | 视口映射 `timeToX/xToTime`（谱面时间↔像素，无独立时钟） | `src/editor/timeline/viewport.ts` |
| Playhead Time | 直接读 `clock.currentTime`（= 原始时钟） | `TimelineCanvas.ts:287,504,532,882`；`OverviewCanvas.ts:256`；`PlayfieldCanvas.ts:117` |
| 时间显示 | Playfield `onTimeChange(clock.currentTime)` → `setTime` → 顶栏/底栏 | `EditorView.tsx:969-977` |
| hitsound 排程 | `when = ctx.currentTime + (eventTime − clock)/rate/1000`（原始时钟，正确） | `src/editor/hitsound/scheduler.ts:92` |
| 放置/编辑 | `getPlayheadTime: () => clock.currentTime`（原始时钟，正确） | `EditorView.tsx:387` |
| Offset（用户/平台） | **不存在**——全项目 grep 无 `outputLatency/baseLatency/audioOffset` | — |
| AudioLeadIn | 解析进 `general.audioLeadIn`，导出回写；播放链路未消费 | `osuParser.ts:786-787`、`osuWriter.ts:257` |

即：修复前**视觉层与排程层共用同一个未补偿的 ctx 渲染时钟**。

## 5. 错误在哪（根因，坐实）

**根因（嫌疑①，坐实）：Web Audio 输出延迟未补偿。**

`ctx.currentTime` 是「采样提交时刻」（渲染头），人耳听到的内容落后一个输出管线延迟
（`baseLatency` 渲染管线段 + `outputLatency` 设备段）。修复前所有视觉读数
（播放头/物件渲染/时间显示/跟随模式）直接用该时钟 → **视觉领先听觉一个延迟量
→ 谱面显得整体提前**，与症状完全吻合（固定偏移，速度/相对节奏正常）。

实测（Chrome 150.0.7871.114，本机，探针 `public/tmp-phase9/offset-probe.html`）：

- `baseLatency = 10.0ms`；`outputLatency` **resume 前报 0、resume 后 48.0ms**
  （播放中还观察到 40/48/56 动态重估——必须实时读取，不能启动时固化）。
- `getOutputTimestamp()` 独立估计可闻滞后（8 采样 ×200ms）：
  **61.8 / 63.3 / 63.9 / 61.8 / 62.5 / 63.2 / 63.8 / 61.8 ≈ 62.7ms**。
- 对照：base+output = 58ms，与 62.7ms 差 ~4.7ms（<10ms 目标内）；
  若只取 outputLatency（48ms）残余 ~14.7ms，超标——**故采用 base+output 求和**
  （对用户任务书 `outputLatency ?? baseLatency ?? 0` 的实测修正，证据如上）。
- 图内自检（OfflineAudioContext 排程 click 于 100/500/1300ms 渲染）：
  onset = 100.0/500.0/1300.0，**样本级精确** → 图内零偏移，偏移只来自输出延迟。

**排除项：**

- 嫌疑②（MP3 gapless 解码偏移）：**带 Xing/Info 头的 MP3 → Chrome decodeAudioData
  样本级裁切**（ffmpeg.wasm/libmp3lame 生成 click 轨对照：WAV 与 MP3 解码后时长同为
  12000.000ms、首 onset 同为 500.003ms，durΔ=0.000ms）。真实 osu! MP3 基本带 Xing →
  无操作。**但裸 LAME 帧（无 Xing fourcc，lamejs 产物）实测 +25.05ms**
  （首 onset 525.053ms、时长 +42.4ms = encoder delay 未裁）——少见边缘情形，
  编码器 delay 无元数据无法可靠得知，按「不盲修」原则不自动补偿，
  已知限制记录在案（§10 遗留）。
- 嫌疑③（AudioLeadIn 重复应用/该用未用）：**均不成立**。全项目仅解析
  （osuParser.ts:786）与导出（osuWriter.ts:257），播放链路 0 处应用——与 ppy/lazer
  语义一致（1:1 不该应用；重复应用也不存在）。详见 §6。
- 嫌疑④（Offset 重复应用/方向错）：**不成立**。唯一锚点
  `AudioClock.startSource`（audioClock.ts:125-133），play/seek/rate 全走它；
  无第二处加减。修复新增的补偿是读取侧纯函数（见 §8），经单测验证不累积。
- 嫌疑⑤（波形 20ms 惯例）：本项目波形与物件/网格共用同一谱面时间基准
  （waveform.ts 1ms 桶从 buffer 0 起 = 谱面 0），**层间本就互相对齐**，无 ppy 的
  波形层单独错位。修复把整层视觉一起平移，层间对齐保持不变——无需引入 20ms 常数。

## 6. AudioLeadIn 是否重复应用

否。应用次数 = 0（解析 1 处、导出 1 处、播放 0 处）。ppy/lazer 同样不消费它
（仅元数据与跨难度一致性检查）。**保持不应用**——若把它加进播放链路，
反而会制造谱面↔音频偏移（它不是 sync 参数，是开局静候时长）。

## 7. Offset 是否重复应用

- 修复前：无任何偏移应用（连一次都没有），症状即「少应用一次输出延迟补偿」。
- 修复后：补偿恰好一次——`VisualOffsetClock.currentTime` 读取侧纯函数
  `source.currentTime − latency×1000×rate`（仅播放中），无内部状态、不进 seek/play
  状态机；seek/play/pause/resume 单测验证不累积（`tests/editor/visualClock.test.ts`）。

## 8. 正负方向规则

- 可闻位置（heardNow）**落后**时钟读数：`heardMapMs = clockMs − totalLatencySec×1000×rate`。
  （延迟发生在播放流上：rate 2 时同一墙钟延迟对应两倍谱面毫秒，故乘 rate。）
- 视觉层（Playhead/物件渲染/波形区/整曲预览播放头/时间显示/跟随模式）读
  `visualClock.currentTime` = heardNow；**暂停时恒 = 原始时钟**（sobe 同规则：
  偏移只 `IsRunning` 时应用，编辑位置精确）。曲首 heardNow 可为负（不 clamp，
  播放头在 0 左侧等待音乐追上，ppy FramedOffsetClock 同样不 clamp）。
- 编辑/放置/hitsound 排程/导出/滚轮 seek 读原始时钟：音乐与 hitsound 经同一输出
  路径、延迟相同，二者天然保持对齐；放置语义不受延迟补偿影响（sobe/ppy 分层）。
- 暂停瞬间播放头会向前跳一个 Δ（视觉从 heard 回到 raw 编辑位）——sobe/ppy 同款
  行为，语义正确（暂停位置 = 音频渲染位置，resume 连续）。
- ppy 的 `+15ms`（Windows/BASS）与我们的 `−latency` 不矛盾：ppy 补的是
  「BASS 上报位置 vs stable 听觉」的经验差（方向依其上报特性），Web Audio 的
  currentTime 规范语义明确（渲染头），可闻恒落后，故恒为负方向。

## 9. 修改文件清单

| 文件 | 变更 |
| --- | --- |
| `src/editor/audio/visualClock.ts` | **新增**。`resolveOutputLatencySec`（base+output 求和，0/负/NaN/缺失→0，实时读取）+ `VisualOffsetClock`（EditorClockLike 包装：播放中 currentTime = source − latency×1000×rate，暂停恒等，其余接口原样转发）。 |
| `src/editor/audio/trackPlayer.ts` | `AudioContextLike` 增加可选 `baseLatency?/outputLatency?`；新增 `get outputLatencySec()`（实时读取，context 未建 → 0）。 |
| `src/editor/audio/debugAudio.ts` | 新增 `OffsetDebugSample` 与 `audioDebug.offsetSample()`（快照 `offset` 字段；DEV no-op 同既有设施）。 |
| `src/editor/EditorView.tsx` | 新增 `visualClock` 实例（包 `player.clock`）；Playfield/Timeline/Overview 三处视觉组件改传 `visualClock`；DEV Offset 调试面板（`data-testid="editor-offset-debug"`，~100ms 采样：raw/vis/Δ/base/out/heard/res/leadIn/nearObjΔ/rate/playing）；scheduler/placement/wheel/audition 等仍用原始 `clock` 不变。 |
| `tests/editor/visualClock.test.ts` | **新增** 14 项：latency 回退链、heardNow 数学、暂停恒等、rate 缩放、seek 不累积、play-pause-resume-seek 一致、实时读取、转发。 |
| `tests/editor/trackPlayer.test.ts` | +3 项：`outputLatencySec` 求和/实时/无 context 降级。 |
| `public/tmp-phase9/offset-probe.html`（gitignore 内） | 诊断探针（延迟实测/WAV-MP3 对照/图内自检），与既有 audio-probe*.html 同惯例留存。 |

未触碰（按范围约束）：`audioClock.ts`、`waveform.ts`、`scheduler.ts`、`osuParser.ts`、
`osuWriter.ts`、controlPoints/BPM/SV/beatLength/HitObject.time/PlaybackRate/Sound Library/后端。
诊断用临时资产生成脚本（ffmpeg.wasm/lamejs）在 `.tmp-offset-probe/`，已随清理删除。

## 10. 修复前后实测数据

修复前（探针 + 代码走读）：

- 输出延迟未补偿：视觉领先听觉 = base+output = **58ms**（heardLag 独立实测 62.7ms）。
- 症状方向吻合：谱面整体显得**提前**（视觉早 ~60ms）。

修复后（浏览器实测，dev server localhost:3000，演示节拍器 120s 轨 + 真实
`phase9-single.osz` 导入播放；数据取自 DEV Offset 面板）：

**四点差值表**（播放中 rate=1；Δ=raw−vis=应用补偿；heard=getOutputTimestamp
独立估计；res=heard×rate−Δ=残余）：

| 采样点 | raw (ms) | Δ (ms) | heard (ms) | res (ms) |
| --- | ---: | ---: | ---: | ---: |
| ~10s | 16621.3 | 58.0 | 59.7 | +1.7 |
| ~30s | 45021.3 | 58.0 | 60.6 | +2.6 |
| ~60s | 69229.3 | 66.0 | 61.7 | −4.3 |
| ~120s | 119136.9 | 50.0 | 46.6 | −3.4 |
| 参考：21.6s | 21658.7 | 58.0 | 53.6 | −4.4 |
| 参考：87.5s | 87560.0 | 58.0 | 57.0 | −1.0 |
| 参考：.osz 12s | 11968.0 | 58.0 | 54.7 | −3.3 |

- Δ 恒等于当时 base+output（播放中 Chrome 动态重估 48→56→40 被实时跟踪），
  **固定偏移、不随时间递增**（区分 offset 与速率问题：速率类问题差值会随时间线性增长）。
- **res 全部 |≤4.7ms| < 10ms 目标**。
- seek 0/3/66.3/119.1s：Δ 恒为当时 latency、vis=raw−Δ 精确，**不累积**。
- pause：Δ=0、vis==raw（66326.2/3000.0/0.0 三处暂停点）；resume：Δ 即时恢复。
- rate 50%：Δ=25.0=50×0.5（按比例，正确）；rate 100% 恢复。
- nearObjΔ：暂停 @3000 → −1000.0（最近物件 2000ms）；@0 → +1000.0（物件 1000ms），正确。
- 门槛：`npx vitest run` = 67 文件 **1166 项全绿**（基线 1149 + 新增 17）；
  `npm run build` ✓；`npx eslint src/editor tests/editor` ✓。

**遗留 / 已知限制**

1. 残余 ~±5ms：来自 Chrome outputLatency 上报粒度（动态重估 ±8ms 抖动）与
   getOutputTimestamp 量化；已在 <10ms 目标内。要再收紧需 getOutputTimestamp
   插值时钟（复杂度/兼容面不值，Safari 不支持）。
2. 无 Xing/Info 头的 MP3（罕见；如 lamejs 裸帧）在 Chrome 解码带 +25ms encoder
   delay——无元数据无法可靠修正，不盲修；若用户图遇此情形，稳定复现特征是
   「全曲恒定 +25ms 且换 WAV 消失」，届时再议（可检测 Xing 缺失并在 DEV 面板提示，
   本期未实现该提示）。
3. Safari 无 `outputLatency`（回落 baseLatency），老浏览器两者皆无 → 补偿 0
   （行为同修复前，不劣化）。
4. 暂停瞬间播放头前移一个 Δ（heard→raw 编辑位）为 sobe/ppy 分层语义的固有表现。
5. 观察（非本次范围）：DEV 计数 `pt`（playToggleClicks/Calls）在自动化驱动下出现
   4/6 不等——element.click 与原生 click 事件路径不同所致，属既有双触发
   instrumentation 的读数解释问题，非 Offset 引入、非播放逻辑缺陷。
6. 观察（非本次范围）：React StrictMode 开发态双跑 `useState` 初始化器 → DEV 计数
   `tp:2/clk:2`（TrackPlayer 构造两次），生产单实例；既有现象，与 Offset 无关。
