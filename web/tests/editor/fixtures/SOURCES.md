# Fixtures 来源与许可

除 `full-coverage.osu`（本项目手写）外，全部取自 ppy/osu 仓库测试资源
（MIT Licence，见 https://github.com/ppy/osu/blob/master/LICENCE）：

| 文件 | 来源（ppy/osu） | 版本 | 覆盖点 |
|---|---|---|---|
| sample-beatmap-osu.osu | osu.Game.Tests/Resources | v14 | 现代完整小图：滑条各类型、edgeSounds/edgeSets、spinner、小数 SliderMultiplier/length |
| soleily-renatus-insane.osu | osu.Game.Tests/Resources（Soleily - Renatus (Gamu) [Insane]） | v14 | 真实 ranked 大图（1003 行）：Colours、完整 Metadata、大量物件 |
| within-temptation-marathon.osu | osu.Game.Tests/Resources（Within Temptation - The Unforgiving (Armin) [Marathon]） | v9 | 真实马拉松老图（7102 行）：v9 语义、海量物件/红绿线 |
| old-stacking.osu | osu.Game.Rulesets.Osu.Tests/Resources/Testing/Beatmaps | v3 | v3 真实老图：+24ms 偏移、旧堆叠、legacy 滑条 |
| beatmap-version-4.osu / beatmap-version-6.osu | osu.Game.Tests/Resources | v4/v6 | 版本头解析、v<5 偏移开关 |
| overlapping-control-points.osu | osu.Game.Tests/Resources | v14 | 等时红绿行合并（绿赢红/样本/SV，红赢 timing）、区段内注释 |
| omit-barline-control-points.osu | osu.Game.Tests/Resources | v14 | effects bit3（omitFirstBarLine 仅红线生效） |
| nan-control-points.osu | osu.Game.Tests/Resources | v14 | 红线 NaN 拒收、绿线 NaN（GenerateTicks=false、SV=1） |
| timingpoint-speedmultiplier-reset.osu | osu.Game.Tests/Resources | v14 | 红线重置 SV 为 1（ppy TestTimingPointResetsSpeedMultiplier） |
| invalid-bank.osu | osu.Game.Tests/Resources | v14 | 尾串 bank 越界（42→Normal）、0=inherit |
| invalid-events.osu | osu.Game.Tests/Resources | v14 | Events 坏行容错、storyboard 行保留 |
| hitobject-combo-offset.osu | osu.Game.Tests/Resources | v14 | type 位（comboOffset）、spinner 后强制 NewCombo、spinner offset 忽略 |
| hitobject-coordinates-legacy.osu | osu.Game.Tests/Resources | v14 | 坐标 (int) 截断 |
| hitobject-coordinates-lazer.osu | osu.Game.Tests/Resources | v128 | v128 坐标保留小数（导入侧） |
| custom-slider-length.osu | osu.Game.Tests/Resources | v14 | P 段红锚点、小数 length |
| duplicate-last-position-slider.osu | osu.Game.Tests/Resources | v14 | 末点重复不延长 |
| adjacent-catmull-segments.osu | osu.Game.Tests/Resources | 无头(=14) | legacy Catmull 相邻同点不拆隐式段 |
| catmull-duplicate-initial-controlpoint.osu | osu.Game.Tests/Resources | 无头(=14) | Catmull 首点重复仍拆段 |
| multi-segment-slider.osu | osu.Game.Tests/Resources | v128 | 显式多段（P/B 混排）、隐式段（仅导入语义，不做 v128 往返） |
| zero-length-sliders.osu | osu.Game.Rulesets.Osu.Tests/Resources/Testing/Beatmaps | v14 | 零长度滑条（repeat 保留/清 repeats 由解析端语义） |
| hitobject-custom-samplebank.osu | osu.Game.Tests/Resources | v14 | 尾串 customIndex/volume |
| hitobject-file-samples.osu | osu.Game.Tests/Resources | v14 | 尾串 filename |
| hitobject-no-addition-bank.osu | osu.Game.Tests/Resources | v14 | additionSet=0 → 跟随 normalSet |
| per-slider-node-sample-settings.osu | osu.Game.Tests/Resources | v128 | 逐节点 edgeSets |
| controlpoint-custom-samplebank.osu | osu.Game.Tests/Resources | v14 | 控制点 customSampleBank 列 |
| sample-point-leniency.osu | osu.Game.Tests/Resources | v14 | `#` 非注释行（坏行→warning+保留） |
| comments.osu | osu.Game.Tests/Resources | v14 | Colours 注释/行内注释剥除 |
| break-between-objects.osu | osu.Game.Tests/Resources | v14 | break 后首物件强制 NewCombo |
| spinner-between-objects.osu | osu.Game.Tests/Resources | v14 | spinner 后强制 NewCombo |
| approach-rate-before/after-overall-difficulty.osu | osu.Game.Tests/Resources | 无头(=14) | AR 缺省=OD（键序无关） |
| out-of-range-difficulties.osu | osu.Game.Tests/Resources | 无头(=14) | 难度 clamp [0,10]、SM [0.4,3.6]、TR [0.5,8] |
| kiai-time-from-the-start-stable.osu | osu.Game.Tests/Resources | v14 | 完整 General 区段 |
| corrupted-header.osu / missing-header.osu / empty-lines-at-start.osu / no-empty-line-after-header.osu | osu.Game.Tests/Resources | — | 头部容错（含 BOM） |
| slider-samples.osu | osu.Game.Tests/Resources | v14 | 统一 vs 逐节点 edgeSounds |

`full-coverage.osu`：手写，覆盖全部已建模区段 + 未知 section + 各类
extraLines（注释/空行/未知键/坏行），用于字节级往返断言。
