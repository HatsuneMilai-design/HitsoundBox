# EDITOR_FEATURE_AUDIT.md — 编辑器功能审计（Sound Editor 收缩方案）

> 日期：2026-10-04（Sound Editor 改造 Phase 1 产物）
> 目的：把当前完整 Beatmap Editor 收缩为「以音效编辑为核心的 osu! Web Sound Editor」。
> 本文档是删除/保留的唯一依据；Phase 2 起按此执行。
> 约束（用户 §二十七/二十八）：不动 Sound Library / 用户系统 / 音频文件 / 数据库 / API / 登录 / 搜索 / 上传 / 下载 / 试听；不删共享代码除非确认依赖；不用 Mock 冒充真实音效。

## 1. 扫描范围

`src/editor/`（28 个源文件，12405 行）+ 关联文件（`src/lib/sounds/soundLibraryService.ts`、`src/lib/api.ts` 的 entryKey/entryUrl、`src/store.ts`、`src/App.tsx`、`src/components/TopBar.tsx`、`tests/editor/` 51 个测试文件 913 项）。

## 2. 现状总览

布局：顶部工具栏（返回/撤销重做/工具 1-4/divisor/缩放/距吸/网格/CS·AR 演示/音量/变速/循环/演示音轨/本地音频/导入导出/保存/工程管理/播放）＋左侧 SoundLibraryPanel＋中央 Playfield＋右侧 HitsoundPanel＋底部 Timeline。

| 区域 | 文件（行数） | 职责 |
|---|---|---|
| 外壳 | EditorView.tsx(1845)、HitsoundPanel.tsx(276)、SoundLibraryPanel.tsx(552) | 装配与全部 UI |
| audio | audioClock(152)、trackPlayer(279)、waveform(126 行未列全)、demoTrack | 主时钟/播放/波形/合成演示轨 |
| beatmap | types(237)、controlPoints(174)、editorBeatmap(301)、combo | 数据模型/控制点/可变模型/combo |
| core | difficulty、editorClock、selection、snap(吸附)、stacking(195) | 公式/时钟接口/选择/吸附/堆叠 |
| objects | hitObject(139)、sliderPath(637)、sliderEvents(162) | 物件/滑条几何/事件生成 |
| playfield | PlayfieldCanvas(292)、interaction(291)、objectRenderer(260)、derivedState(213)、sliderBody、demoBeatmap(183) | 渲染与指针交互 |
| timeline | TimelineCanvas(679)、viewport(125)、grid(126)、lanes(150)、dragOps | 时间轴 |
| hitsound | eventTable(280)、sampleResolver、sampleCache(137)、scheduler(128)、hitsoundClipboard、libraryBinding | 音效核心 |
| input | shortcuts(182)、tools(419)、clipboard | 快捷键/放置/剪贴板 |
| history | commands(312)、history(141) | Undo/Redo |
| import/export | osuParser(968)、oszImport(344)、sampleMatch(147)、osuWriter(370)、oszExport(145) | .osu/.osz 无损进出 |
| persistence | localStore(344)、projectFile、sampleMap | 工程持久化 |

## 3. 功能分类

### A. 必须保留（原样，直接服务音效编辑）

| 功能 | 位置 | 理由（对应需求） |
|---|---|---|
| 音频 load/play/pause/stop/seek/loop/volume/rate | `audio/`（demoTrack 除外，见 D） | §三 |
| Timeline 视口/缩放/播放头居中/滚轮行为 | `timeline/viewport.ts`、`TimelineCanvas.ts` | §三、§二十五 |
| 音频波形 | `audio/waveform.ts` + Timeline 波形层 | §三、§二十三 |
| 节奏网格 1/1–1/16、红绿线/meter/kiai 显示 | `timeline/grid.ts`、`lanes.ts` | §十一 |
| HitObject 时间位置显示（圈点/滑条条/转盘段） | `timeline/lanes.ts` + TimelineCanvas | §三 |
| 选择模型（点选/Ctrl 加选/框选/全选） | `core/selection.ts`、interaction.ts 选择部分 | §七、§十三 |
| 数据模型全量（含 slider edgeSounds/edgeSets、HitSample inherit 标记） | `beatmap/` | §五、§二十一、§二十二 |
| 堆叠显示 | `core/stacking.ts` | Playfield 载体显示正确性 |
| 滑条几何/事件（tick/repeat 位置） | `objects/sliderPath.ts`、`sliderEvents.ts` | slider tick/repeat 音效事件与显示必需 |
| 圈大小/approach 渲染（CS/AR） | `core/difficulty.ts` 的 CS/AR 部分、`objectRenderer.ts` | Playfield 载体显示 |
| Hitsound 全链路（事件表/解析器/缓存/排程/面板） | `hitsound/`、`HitsoundPanel.tsx` | §五/八/十三/十四 |
| Sound Library 面板与服务层 | `SoundLibraryPanel.tsx`、`lib/sounds/soundLibraryService.ts` | §六/十九 |
| Undo/Redo 全量（命令+事务+history.subscribe） | `history/` | §十八 |
| .osu/.osz 无损进出、样本回配、内嵌样本 | `import/`、`export/` | §二十一 |
| 工程持久化（含 sampleMap 侧车、资产 store） | `persistence/` | §十七（工程）、§二十 |
| 物件复制/粘贴/剪切/全选（音效载体复制） | `input/clipboard.ts` | §七批量操作的补充 |
| hitsound 复制/粘贴（Ctrl+Shift+C/V，含逐节点） | `hitsound/hitsoundClipboard.ts` | §十四 |
| sampleRef（entryKey）=「Sound ID」 | `beatmap/types.ts`、`hitsound/sampleResolver.ts` | §二十：entryKey 即 Sound ID，不存音频二进制（现状已合规） |
| 快捷骨架（matchShortcut 纯函数 + DOM 薄封装） | `input/shortcuts.ts` | §十二（重构基座，见 B） |

### B. 修改后保留

| 功能 | 位置 | 修改内容 |
|---|---|---|
| EditorView 布局 | `EditorView.tsx` | 重构为 §二十五：删除 dev 演示控件（CS/AR 按钮、距吸/网格按钮、演示音轨/本地音频按钮的收入「开发」折叠）；工具栏聚焦 Play/BPM/Snap(divisor)/Volume/变速/循环/导入导出/保存/快捷键面板入口 |
| TimelineCanvas | `timeline/TimelineCanvas.ts`、`lanes.ts` | **加 Sound Lanes（§二十三）**：waveform 之下/物件行之旁新增 hitnormal/clap/whistle/finish/custom 五条音效轨道，按事件表渲染音效标记（不同色/形，§九）；轨道数据复用 `hitsound/eventTable`（虚拟化取窗，§二十四） |
| 快捷键系统 → Shortcut Manager | `input/shortcuts.ts`（重构） | §十二：新增 Space 播放/暂停；保留 W/E/R 与 Shift+W/E/R（lazer 惯例）；§十五：快捷键面板（功能/当前键位/搜索如「whistle」）；§十六：冲突检测（重定义时弹提示，不静默覆盖）；§十七：键位映射存 localStorage（`osl-editor-shortcuts` v1），启动加载；删除 C 类键位（Y/G/nudge） |
| 放置工具 | `input/tools.ts` | 圈/转盘放置原样保留；**滑条放置简化为两点直线**（点头部→点尾部→完成，删除多锚点/红锚点/段类型推断）；删除全部距离吸附/网格/磁性吸附调用（随 C 类 snap.ts）；±2ms 替换、首红线前拒绝、样本继承保留 |
| Playfield 指针交互 | `playfield/interaction.ts` | **删除拖动改位置手势**（§十）与其吸附链；保留点选/Ctrl 加选/框选；右键删除保留 |
| Timeline 拖拽 | `timeline/dragOps.ts` | 保留：拖物件改时间（音效定位，§三）、拖尾改 spanCount（§四 Slider Repeat）、Shift+拖尾调 SV（§十一 SV）；无位置类操作，改动小 |
| HitsoundPanel | `HitsoundPanel.tsx` | 保留全部；增强：**组合试听按钮**（§八：sampleset+各 addition 单独与组合试听，soft+whistle 等一键）、与 Shortcut Manager 状态联动显示 |
| 难度公式 | `core/difficulty.ts` | 精简：保留 CS/AR；OD 判定窗/HP 若确认无引用则移除导出（Hitsound 编辑不使用） |
| 空工程兜底 | `playfield/demoBeatmap.ts` | 保留为空工程演示，收窄为 dev-only 门控 |

### C. 完全删除

| 功能 | 位置 | 依据 |
|---|---|---|
| **core/snap.ts 整个文件**（beatSnapDistance/findSnappedDistance/gridSnap/magneticSnap/distanceRingSnap） | `core/snap.ts` | §十「Distance Snap 编辑」及位置吸附体系；引用面已查实：`input/tools.ts`(5 处)、`playfield/interaction.ts`(4 处)，随本次清理 |
| **物件拖动改位置手势**（snapMovePosition/clampGroupDelta/拖动状态机） | `playfield/interaction.ts` 拖动分支 | §十「物件拖拽改变地图布局」 |
| **滑条多锚点/红锚点放置** | `input/tools.ts` 滑条分支 | §十「复杂 Slider 几何编辑」（改为 B 类两点直线） |
| 快捷键：Y 距吸、G 网格循环、Ctrl+方向键 1px 微调 | `input/shortcuts.ts` 对应分支 + EditorView handlers | 服务于位置编辑，随功能删除 |
| 工具栏：距吸/网格循环按钮、CS 2·4·6 / AR 5·9 演示按钮 | `EditorView.tsx` | 地图视觉编辑/演示性质 |
| 测试：`tests/editor/snap.test.ts`(18 项)删除；`interaction.test.ts` 拖动用例改写；`tools.test.ts` 吸附用例改写 | `tests/editor/` | 随功能删除 |
| 旋转/缩放/镜像/翻转/Pattern/Distance Snap/Mod/SR/PP/Storyboard/Skin/Ranking/发布 | — | **从未实现**（ppy/sobe 有，本编辑器未做），无代码可删，仅记录 |

### D. 暂时保留但隐藏（dev-only 门控或折叠）

| 功能 | 位置 | 处置 |
|---|---|---|
| DEV fixture 下拉（fixtures/.osz 测试包入口） | `EditorView.tsx` `DEV_FIXTURES` | 保持 `import.meta.env.DEV` 门控，收进「开发」折叠菜单 |
| 调试行（obj/sel/hs/aud/…） | `EditorView.tsx` | 同上，dev-only |
| 演示节拍器音轨 / 本地音频按钮 | `audio/demoTrack.ts` 等 | dev-only（无音频工程的占位；生产隐藏，正式音频来源=.osz 的决策不变） |
| demoBeatmap 演示图 | `playfield/demoBeatmap.ts` | dev-only 空工程兜底 |

## 4. 快捷键系统现状（`input/shortcuts.ts`，182 行，已逐行审读）

纯函数 `matchShortcut`（可单测）+ `attachEditorShortcuts` DOM 薄封装（忽略输入框）。当前绑定：

| 键 | 功能 | 收缩后 |
|---|---|---|
| Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z | 撤销/重做 | 保留 |
| Ctrl+S | 保存 | 保留 |
| Ctrl+A / C / X / V / D | 全选/复制/剪切/粘贴/duplicate | 保留 |
| Delete / Backspace | 删除选中 | 保留 |
| W / E / R | toggle whistle/finish/clap | 保留（§十二 lazer 惯例） |
| Shift+W / E / R | bank normal/soft/drum | 保留 |
| Ctrl+Shift+C / V | 复制/粘贴 hitsound | 保留 |
| 1/2/3/4 | 工具 选择/圈/滑条/转盘 | 保留 |
| Esc | 取消放置/清除选择 | 保留 |
| Y / G / Ctrl+方向键 | 距吸/网格/微调 | **删除（C 类）** |
| **Space** | **未绑定** | **新增：播放/暂停（§十二）** |

缺口：无键位自定义、无冲突检测、无持久化、无快捷键面板——Phase 6 按 §十五-十七 实现 Shortcut Manager。

## 5. Sound Library 当前 API（只读复用，不改）

- 服务层 `src/lib/sounds/soundLibraryService.ts`：`listLibraries()`、`getLibraryFiles(id)`、`search(query)`（防抖）/`searchImmediate`、`exists(entryKey)→'yes'|'no'|'unknown'`、`loadExists`、`entryUrl(entryKey)`、`buildCategoryTree`、`subscribe`。数据落 store.ts 的 `communityFiles` 缓存，LibraryPage 与 Editor 共享同一份（§二十一合规）。
- HTTP（既有，不动）：`/api/sounds`、`/api/tree`、`/api/search`、`/api/libraries*`（detail/files/download）；音频路由 `/sounds/*`、`/sounds-extra/*`、`/community/:id/*`（Range）、静态 `/samples/official/v2/*`。
- `entryKey = baseUrl + '|' + path` 即 §二十的 Sound ID。

## 6. HitSound 当前数据结构（`beatmap/types.ts`，合规无需改）

```ts
HitSoundFlags { whistle, finish, clap }              // hitnormal 恒在（叠层）
HitSample { normalSet, additionSet,                   // + normalSetInherit/additionSetInherit（.osu 0 值）
            customIndex, volume, sampleRef?, rawFilename? }
Slider { curvePoints, spanCount, pixelLength,
         edgeSounds: HitSoundFlags[],                 // 逐节点（head/repeat…/tail，§二十二）
         edgeSets: { normalSet, additionSet }[] }
```
控制点行 `TimingPointRow`（红绿一体，SV/kiai/meter/sampleset/volume，§十一全在）。事件表 `hitsound/eventTable.ts` 已把「物件+控制点继承（ppy +5/+6ms 容差）」解析为最终发声事件——Sound Lanes（§二十三）直接消费它，无需新数据层。

## 7. 删除依赖影响分析（Phase 2 执行依据）

1. `core/snap.ts` 引用面（已 grep 确认）：`input/tools.ts` 5 处（放置吸附）、`playfield/interaction.ts` 4 处（拖动吸附）。两处都在 C/B 清理范围内，**无其他引用**，可整文件删除。
2. interaction.ts 拖动删除后：点选/框选逻辑保留；`attachPlayfieldInteraction` 签名瘦身，EditorView 相应 deps（getGridSize 等）同步删。
3. nudge（Ctrl+方向键）删除：`editorBeatmap.setObjectPosition` 仍被拖动/命令使用？——拖动删除后仅剩 nudge 与滑条连带平移（`setObjectPosition` 对 slider 平移 curvePoints，Phase 5 修）。结论：`setObjectPosition` 保留在模型层（导入/未来需要），UI 入口全删。
4. CS/AR 演示按钮删除：难度数据仍由 .osu 导入提供（渲染需要），仅删 dev 切换按钮。
5. 共享代码确认：`lib/sounds/*`、`lib/api.ts`、`lib/audio*`、`store.ts`、`App.tsx`、`TopBar.tsx` **零删除**；Sound Library 页面与用户系统零触碰。
6. 测试：删除 3 个文件的用例 + 改写 2 个文件；其余 48 个测试文件不动，必须保持全绿。

## 8. Phase 2–10 执行预告（按用户 §二十六 排期）

| Phase | 内容 | 主要落点 |
|---|---|---|
| 2 | 删除 C 类（snap.ts、拖动手势、多锚点放置、Y/G/nudge 键、dev 按钮、对应测试） | core/snap.ts、interaction.ts、tools.ts、shortcuts.ts、EditorView.tsx |
| 3 | Sound Editor Core 重构（模型瘦身确认、事件表即音效数据源） | beatmap/、hitsound/eventTable.ts |
| 4 | Sound Library Integration 复核（§六/十九 Replace Sound 流程：选中→快捷键→面板定位→试听→Enter 绑定） | SoundLibraryPanel.tsx、EditorView.tsx |
| 5 | **Sound Lanes 五条音效轨道**（§二十三/九/二十四） | timeline/、hitsound/eventTable.ts |
| 6 | Shortcut Manager（Space、面板+搜索、冲突检测、localStorage 持久化） | input/shortcuts.ts → input/shortcutManager.ts |
| 7 | Slider 音效逐节点复核（head/tick/repeat/tail、Edge Sets/Addition，§二十二） | HitsoundPanel.tsx、eventTable.ts |
| 8 | .osu/.osz 音效兼容回归（round-trip 全 fixture 复跑） | tests/editor/ |
| 9 | 性能（Sound Lanes 虚拟化 + marathon 6503 物件复测） | timeline/、perfMarathon.test.ts |
| 10 | 完整测试（vitest/build/浏览器/TEST_REPORT.md 更新） | 全套 |

## 9. 确认点（Phase 2 开工前）

1. 滑条放置简化为「两点直线」（多锚点几何删除）——如需多段滑条，先导入再改音效。认可？
2. 物件拖动改位置**完全删除**（位置仍可随 .osu 导入保留，只是不能拖）。认可？
3. OD 判定窗/HP 公式若确认无引用将随精简移除（不影响任何音效功能）。

## 10. 执行结果（2026-10-04 补记，Phase 1–10 全部完成）

| Phase | 提交 | 状态 | 结果摘要 |
| --- | --- | --- | --- |
| 1+2 | `ad2a5e7` | ✅ | 审计（本文档 §1–9）+ C 类删除（snap.ts/拖动手势/多锚点/Y·G·nudge/dev 按钮）；898 项全绿（净 −15） |
| 3 | `96a0238` | ✅ | 音效轨道数据层 soundLanes + 共享编辑操作 soundEditOps；932 绿 |
| 4 | `2f48fe1` | ✅ | Replace Sound（F → 搜索 → Enter 批量绑定）；948 绿 |
| 5 | `f4c4e25` | ✅ | Sound Lanes 五条音效轨道（渲染/虚拟化/密度合并角标/反查）；972 绿 |
| 6 | `c1e0bc9` | ✅ | Shortcut Manager（Space/27 动作面板+搜索/冲突检测/localStorage v1）；1009 绿 |
| 7 | `7a55360` | ✅ | Slider 逐节点音效（§二十二：Tab 聚焦/节点级 W·E·R+Shift/tick 提示/试听修复）；1051 绿 |
| 8+9 | `c2927d7` | ✅ | .osu/.osz 兼容回归（soundDataFlow 9 项）+ 性能复核（269.6fps 无回退）；1061 绿 |
| 10 | 未提交 | ✅ | 完整测试与文档对齐：全门槛复跑 + 浏览器全流程逐项通过；**暴露并修复阻断 bug「物件 id 跨会话冲突」**（`reserveObjectIds` + `objectIdCollision.test.ts` 3 项回归）；TEST_REPORT.md 重写、AGENTS.md 更新；1064 绿 |

§9 确认点均按方案执行（两点直线滑条、拖位置删除、OD/HP 导出保留未引争议）。
验收证据、最终键位表、性能数据与遗留清单见 `TEST_REPORT.md`（2026-10-04 重写版）。
