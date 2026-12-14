# TEST_REPORT.md — 测试与验证状态（2026-10-06 重写）

<!-- slider-body-material-released-2026-11-07:start -->
## 网页默认与自定义滑条材质已发布（2026-11-08）

用户先授权发布，随后明确默认皮肤也一起修改、验证后发布。北京时间2026-11-08 00:27:21，发布源919f4f774967d694cac33c0da4475473bb58c2f1（切流前同对象备份私有origin/master及codex/slider-body-material-release），Worker e3944099-0712-4150-846a-f497b5bea67f经deployment 9f419394-3a41-4703-8a41-a3e90ad4983c接管100%。本次最终通过GitHub官方Git Data API保留原始tree/commit，两个ref分别更新，最终均读回同对象；atomic:false，不冒称原Git push成功。

默认body按固定ppy/osu当前Argon链采用25/29判定半径、组合色边框与组合色/5／0.98alpha核心；自定义Legacy保留独立0.7alpha径向渐变、边框和外阴影。共同采用真实最近距离/Max union、R16F／RGBA8过滤及一次合成；越界只裁输出，堆叠和resize缓存原点正确。其余默认圈／球／箭头、原时序保持，不冒称整套Argon、实际framework捕获或stable exact。

精确源码327套／4432项、lint／前后端类型／4019静态与4060产物构建／dry-run通过；80后端输入和16迁移文件保持，沿用1fe已新跑的218项，本轮未重跑。独立GPU120场最大RGB误差1；本机36精确案例，本机及生产各12组实际应用／48定位帧／12组播放／4组越界resize／4组选中＋1PWA通过，生产探针0。最终62次只读HTTP及49资源字节、共享音频SHA／HEAD／Range与皮肤匿名401通过；应用异常及业务写0。本机首build、UI夹具及复用inventory检查失败均独立保留，不称首跑全绿。

日志250→251旧250条完整；PWA19→20、旧缓存清理、当前编辑器/atlas字节与离线壳／谱面恢复通过，不重复计新增离线皮肤或音效开关。正式工作区C:/Users/<user>/.codex/worktrees/shared-sound-release/osu-sound-library，分支codex/slider-body-material-release；主目录仍混合，不直接部署。兼容前版311ba245-456e-4c37-a38d-7abcb9982ef1，禁止ba0e及任何忽略schema4皮肤pins／共享引用的GC Worker。私人素材／临时包／真实皮肤截图不发布或备份，三份私人入口未读内容；无迁移、生产登录完成、上传、云保存或数据清理。品牌、域名／OAuth、DB-R2、*/15cron、免费套餐、声音／跟随圈／滚轮和C++保持。完整见[RELEASE](ui-audit/2026-11-07/slider-body-material-release/RELEASE.md)与[completion](ui-audit/2026-11-07/slider-body-material-release/completion.json)。下方本机未发布记录保留历史，由本轮授权及实测覆盖。
<!-- slider-body-material-released-2026-11-07:end -->


<!-- slider-repeat-lazer-released-2026-11-07:start -->
## 网页折返箭头 lazer 对齐已发布（2026-11-07）

用户明确发布本轮修复。北京时间2026-11-07 18:21:53，发布源1fe5401cbd54d939da59fe17b97fd3d2e028f28c（切流前同对象备份私有origin/master与codex/slider-repeat-lazer-release），Worker 311ba245-456e-4c37-a38d-7abcb9982ef1经deployment 6d995903-6b7d-4a8a-ab0d-d91c8e5ae79f接管100%。按固定ppy/osu与实际framework实现箭头事件END/HEAD、独立初显、官方300ms呼吸和命中放大淡出，含旧Version摇摆冻结、原图/@2x裁切、代理层级、线性RGB和原始FontAwesome默认字形。完整body对应官方SnakingIn=false；箭头正常Hit、原圈编辑器标记保留，不声称整个lazer场景GPU像素一致。

精确源码325套／4367项、lint／前后端类型／4019静态与4060产物构建／dry-run通过；正式C新跑workerd218项、80输入SHA固定。两轮SQLite深TEMP初始化失败已独立保留，仅缩短测试TEMP后重跑通过。本机240精确样本／6序列／30 RGB，本机及生产各12组实际应用／144定位帧／48 RGB帧／12组播放＋1 PWA通过，生产无本机探针。生产最终62次匿名只读HTTP、原始HTML及49资源（含4字体／来源／许可）、共享音频SHA／HEAD／Range和皮肤匿名401通过；另保留首轮5请求TLS失败，累计67尝试，不冒称网络首次全绿。应用异常／业务写入0。

日志249→250旧249条完整；PWA18→19、旧缓存清理、编辑器/atlas精确缓存及离线壳／谱面恢复实测，不冒称新增离线私人皮肤或声音开关覆盖。正式工作区C:/Users/<user>/.codex/worktrees/shared-sound-release/osu-sound-library，分支codex/slider-repeat-lazer-release；主目录仍混合，不直接部署。兼容前版602a6a11-a84d-4824-b22b-99ab148656e3保留schema4皮肤与共享引用，禁止ba0e26e8-3b4a-46bd-a114-cd6fa0a6b422及忽略pins的GC Worker。原私人素材／临时包不部署或备份，三份私人入口只读元数据；无迁移、生产登录完成、上传、云保存或数据清理。品牌、域名／OAuth、DB-R2、*/15cron、免费套餐、既有声音／跟随圈／滚轮和C++保持。完整见[RELEASE](ui-audit/2026-11-07/slider-repeat-lazer-release/RELEASE.md)与[completion](ui-audit/2026-11-07/slider-repeat-lazer-release/completion.json)。下方未发布记录保留历史，由本轮授权与实测覆盖。
<!-- slider-repeat-lazer-released-2026-11-07:end -->


<!-- slider-repeat-fade-released-2026-11-07:start -->
## 网页滑条头折返箭头渐显已发布（2026-11-07）

用户明确发布本轮修复。北京时间2026-11-07 17:03:57，发布源bd215d163a790dd08f957d90a0f663ce874dcda3（切流前同对象备份私有origin/master与codex/slider-repeat-fade-release），Worker 602a6a11-a84d-4824-b22b-99ab148656e3经deployment 62ae7a7b-16d4-49e1-9df2-0864a9ef3e6d接管100%。头下方折返箭头从slider.time即头判定／开始淡出的瞬间150ms线性渐显，不等待700／240ms完全透明；后续短段取min(spanDuration,150)，各次折返独立初显，首个独立远端、原尺寸收缩及拍点动画保持。

精确源码323套／4307项、完整lint／前后端类型／4015静态与4056产物构建／dry-run新跑通过；后端75份SHA保持，复用前轮workerd218项，本轮未重跑。本机138精确Canvas探针与9组实际应用／81定位帧、生产9组实际应用／81定位帧及各9组连续播放通过。生产58次只读HTTP、原始HTML及45资源字节、共享音频SHA／HEAD／Range和皮肤匿名401通过，异常／业务写入0。日志248→249旧248条完整，PWA17→18、旧缓存清理、当前编辑器缓存字节与离线壳／本机谱面恢复实测；不冒称新增离线皮肤／声音开关覆盖。

正式工作区C:/Users/<user>/.codex/worktrees/shared-sound-release/osu-sound-library，分支codex/slider-repeat-fade-release；主目录仍混合，不直接部署。兼容前版Worker850ca94c-71db-49a0-be2c-4a218eab00a6保留schema4皮肤与共享引用；禁止回到ba0e26e8-3b4a-46bd-a114-cd6fa0a6b422及忽略皮肤引用的GC Worker。用户原皮肤及临时包不部署／备份，三份私有入口仅元数据核对；无迁移、生产登录完成、上传、云保存或数据清理。品牌、域名／OAuth、DB-R2、*/15cron、免费套餐、已发布皮肤开关／限幅器／跟随圈／平滑滚轮及C++保持。完整见[RELEASE](ui-audit/2026-11-07/slider-repeat-fade-release/RELEASE.md)和[completion](ui-audit/2026-11-07/slider-repeat-fade-release/completion.json)。下方未发布记录保留历史，由本轮明确授权与实测覆盖。
<!-- slider-repeat-fade-released-2026-11-07:end -->


<!-- custom-skin-released-2026-11-07:start -->
## 网页自定义皮肤与音效开关已发布（2026-11-07）

用户完成真实皮肤测试及开关后重新明确发布。北京时间2026-11-07 14:53:48，发布源f552b697dd7a0319d93a85f1aecc52ab1236a8cb（切流前已同对象备份私有origin/master与codex/custom-skin-release），Worker 850ca94c-71db-49a0-be2c-4a218eab00a6经deployment 3adb9948-750a-4d0b-b017-da6bc1a2c1c0接管100%。视图菜单支持.osk／.zip导入、长期本机保存、私人云端副本与独立删除；使用皮肤音效开关在两处同步、独立本机记忆，谱面音效优先，关闭保留外观与歌曲。

精确源码322套／4294项、完整lint／前后端类型／4015静态与4056产物构建／dry-run通过；正式C工作区新跑真实workerd218项，本机正式构建30组、生产三窗口30组与PWA离线恢复通过。生产58次匿名只读HTTP、原始HTML及45资源字节、共享音频SHA／HEAD／Range和私人皮肤匿名401通过，页面／处理器异常及业务写入0。日志247→248旧247条完整，PWA16→17与旧缓存清理实测。

schema v4惰性幂等初始化，无手工迁移；禁止回到ba0e26e8-3b4a-46bd-a114-cd6fa0a6b422或任何忽略editor_skin_blobs引用的GC Worker，共享音效引用边界同时保持。生产未完成登录、皮肤上传／删除或云保存；云端写入验证来自隔离环境。原皮肤和临时OSK／OSZ不发布、不收录，三份私有入口未读。仅支持标准静态物件／数字／配色／音效，不声称全套皮肤及默认音效离线兼容。

正式工作区C:/Users/<user>/.codex/worktrees/shared-sound-release/osu-sound-library，分支codex/custom-skin-release；主目录仍混合，不直接部署。品牌、域名／OAuth、DB-R2、*/15cron、免费套餐、既有音频限幅／空心跟随圈／平滑滚轮和C++客户端保持。完整见[RELEASE](ui-audit/2026-11-07/custom-skin-release/RELEASE.md)与[completion](ui-audit/2026-11-07/custom-skin-release/completion.json)。下方未发布条目保留历史，由本轮明确发布和实测覆盖。
<!-- custom-skin-released-2026-11-07:end -->


<!-- playing-wheel-released-2026-11-07:start -->
## 网页播放中滚轮平滑跳转已发布（2026-11-07）

用户明确发布本轮修复。北京时间2026-11-07 13:21:01，发布源40537aea503950d0531bfa711414b4aeba38a52b（切流前已同对象备份私有origin/master与codex/playing-wheel-release），Worker ba0e26e8-3b4a-46bd-a114-cd6fa0a6b422经deployment 6809663c-5aae-4745-b32f-dc6e3f308761接管100%。播放中滚轮画面以300ms OutQuint过渡至继续推进的可闻位置，原始音频立即seek一次并保持播放；连滚保留每步，暂停在当前画面停止，超过5秒仍直接跳。

精确源码314套／4212项全量测试、完整lint、前后端类型、正式构建4015静态／4041guard及dry-run通过；后端与配置／依赖／构建脚本保持，沿用真实workerd204项证据，本轮未重跑。生产41次只读HTTP、原始HTML与30资源字节、共享音频SHA／HEAD／Range、实际前后滚轮／三连滚／暂停及PWA离线回归通过，页面异常和业务写入0。公众日志246→247、旧246条完整，PWA15→16与旧缓存清理实测。

正式工作区C:/Users/<user>/.codex/worktrees/shared-sound-release/osu-sound-library，当前分支codex/playing-wheel-release。已发布空心跟随圈及音频限幅器、共享引用后端、品牌、域名／OAuth、DB-R2、*/15cron、免费套餐和C++客户端保持，无迁移／生产登录完成／上传／云保存。前一兼容Worker为a5558938-ea74-4d23-ae59-61e933265555，禁止回退到不识别共享引用的旧Worker；主目录仍混合，不直接部署。完整见[RELEASE](ui-audit/2026-11-07/playing-wheel-release/RELEASE.md)与[completion](ui-audit/2026-11-07/playing-wheel-release/completion.json)。下方本机未发布段落保留历史状态，由本轮明确发布授权和实测结果覆盖。
<!-- playing-wheel-released-2026-11-07:end -->


<!-- slider-follow-released-2026-11-07:start -->
## 网页滑条空心跟随圈已发布（2026-11-07）

用户明确“发布”本轮只留边、内部透明的跟随圈。北京时间2026-11-07 12:53:08，发布源a4cf6869cfbdb4ea6c363b2c47023b1de857a813（切流前已同对象备份私有origin/master与codex/slider-follow-release），Worker a5558938-ea74-4d23-ae59-61e933265555经deployment 67a7e74d-0d96-4c59-98a9-b5ef7d1ae104接管100%。正式站hitsoundbox.com。圈的尺寸、展开、tick／折返脉动及结束动画参考官方Argon；内部透明覆盖原Argon填充，原白球保留，不声称整套皮肤逐像素一致。

精确发布源码314套／4201项全量测试、完整lint、前后端类型、正式构建4015静态／4041guard及dry-run通过。后端源码与配置、依赖和构建脚本保持，沿用前一轮真实workerd204项证据，本轮未重跑。生产41次只读HTTP、HTML及30份静态资源字节、共享音频SHA／HEAD／Range、1440／390／1024px共48个定位帧及连续播放、暂停／倒退／曲线和PWA离线恢复通过；内部填充调用、页面／处理器错误及业务写入均0。公众日志245→246、旧245条完整；PWA14→15及旧缓存清理实测。

已发布爆音修复、共享引用后端、品牌、域名／OAuth、DB-R2、*/15cron、免费套餐及C++客户端保持，无迁移／生产登录完成／上传／云保存。正式工作区C:/Users/<user>/.codex/worktrees/shared-sound-release/osu-sound-library，当前分支codex/slider-follow-release；主目录仍为混合版本，不直接部署。前一兼容Worker为5070c9ea-fa7d-4836-812b-5cb5abb869db，禁止回退到不识别共享引用的旧Worker。完整见[RELEASE](ui-audit/2026-11-07/slider-follow-release/RELEASE.md)及[completion](ui-audit/2026-11-07/slider-follow-release/completion.json)。下方“本机修订，未发布”段落保留历史状态，不覆盖本节。
<!-- slider-follow-released-2026-11-07:end -->


<!-- editor-audio-overlap-released-2026-11-07:start -->
## 网页编辑器叠加爆音修复已发布（2026-11-07）

用户明确要求发布本轮修复。北京时间2026-11-07 12:14:51，发布源b49ccb756711ef3b42c408204d23482cfb0d4cda（私有origin/master及codex/editor-audio-overlap-release同对象备份），Worker 5070c9ea-fa7d-4836-812b-5cb5abb869db经deployment 224b87a9-fe9a-46ca-a5eb-33f1b22c11e0接管100%。正式站hitsoundbox.com。歌曲／音效／循环／试听使用立体声联动前瞻增益，0.98采样峰值保护，画面按256帧图内延迟补偿。

独立发布源码312套／4177项经首轮及PWA旧版本夹具修正补跑覆盖通过，完整lint／前后端类型／正式构建4015静态与4041guard／dry-run、新跑真实workerd204通过。生产41次只读HTTP、HTML及30静态资源字节一致、共享音频SHA／HEAD／Range、实际桌面／手机四层内嵌播放和PWA离线回归通过；最高峰值0.9800000190734863，业务写入及页面／处理器错误0。公众日志244→245、旧244条完整；PWA13→14及旧缓存清理实测。

品牌、共享引用后端、域名／OAuth、DB-R2、*/15cron、免费套餐及C++客户端保持，无迁移／生产登录完成／上传／云保存。原始本机夹具实际使用官方音效的描述更正已记录；本次明确序号1、严格核对4个0.2秒音效同刻发声。0.98为采样峰值，不冒称true-peak或主观听感全覆盖；兼容回退仍有静态限幅音质限制。

正式源码工作区仍为C:/Users/<user>/.codex/worktrees/shared-sound-release/osu-sound-library，当前分支codex/editor-audio-overlap-release；主目录仍是混合版本，不直接部署。兼容回退为本次前的bca91d81，禁止退回不识别共享引用的旧Worker。完整见[RELEASE](ui-audit/2026-11-07/editor-audio-overlap-release/RELEASE.md)及[completion](ui-audit/2026-11-07/editor-audio-overlap-release/completion.json)。
<!-- editor-audio-overlap-released-2026-11-07:end -->


<!-- shared-sound-recovery-complete-2026-11-07:start -->
## 共享音效一次性续跑完成（2026-11-07）

北京时间08:08:36最小数据库及旧音频SHA/HEAD/Range读取恢复；本次已完成原job 3bb8f477-271f-4589-80f4-821f1b5362d1，原2442个R2路径全部完成（2434迁移+8个cron先共享），2487/2487当前文件指纹与逐文件location/size/SHA核对通过。保留2487条逻辑文件、2个库、文件名/目录/旧URL/归属/权限；212份R2重复音频内容合并为2230份canonical，旧地址保留小型引用。45个既有static ASSETS只索引身份。

原R2音频对象598771154字节，实测after 559261486字节（canonical 558947097+全部引用314389），净减少39509668字节，约39.51MB。空间三项独立对账残差均0；未核验canonical不做GC。八条过期size精确CAS后逻辑登记603708124→604117590（+409466，不是物理空间变化）；另修正906—909四条legacy来源先后，原origin rowid保留。

原f8控制器/同一持久预算累计60/60真实完整检查，包含一次已预算的原API索引初始化；没有重置cap或原before。最终20分散音频100次SHA/HEAD/Range请求、全量身份/来源/权限字段、两库API全部SHA与大小、首页/PWA及官网搜索通过。不存在现存private样本，未冒报private实测。新通道、8793/8794与唯一新TEMP凭据已清理，E6CD原私有入口已还原，产品源码差异为空；一次性automation已删除。

保持免费。正式Worker仍bca91d81-3647-47b7-a0af-61ecfaca11b7（source 912870321e815ae052c31d1de992f29b2d7140ef），PWA13/日志244/域名/OAuth/DB-R2/原*/15 cron与C++客户端保持。共享引用兼容回退边界继续生效，不回到不识别引用的旧Worker。完整当前证据见[RELEASE](ui-audit/2026-11-06/shared-sound-release/RELEASE.md)及[completion](ui-audit/2026-11-06/shared-sound-release/completion.json)。下方11月6日“未恢复/未完成”段落为当时历史状态，不能覆盖本节。
<!-- shared-sound-recovery-complete-2026-11-07:end -->


<!-- shared-sound-recovery:start -->
## SHA-256共享引用发布与免费额度恢复（2026-11-06，迁移未完成）

用户已明确选择“保持免费，等11月7日08:00额度重置”。不升级套餐、不订阅收费、不创建额外公网维护服务。当前音效／数据库接口受D1免费日读取额度耗尽影响返回500，**尚未恢复，不可宣称全量去重完成**；静态页面／health可200，不能代替业务读取恢复。已设置北京时间2026-11-07 08:05的一次性本地续跑，先验证业务恢复再续原job；需要本机和Codex保持可运行。

首版共享引用源37e521ce于14:13上线；后续最小读取预算修复源912870321e815ae052c31d1de992f29b2d7140ef已私有同对象备份origin/master和codex/shared-sound-release。Worker bca91d81-3647-47b7-a0af-61ecfaca11b7经deployment c61701c5-a0e1-4e28-bbba-7c92f24db5a8于北京时间17:39:14接管100%。正式工作区C:/Users/<user>/.codex/worktrees/shared-sound-release/osu-sound-library；不从主目录混合产品源码部署。前端29资源／入口48735373…／PWA13／日志244字节保持，域名／OAuth／DB-R2绑定／*/15 cron及C++客户端保持。

完整311套／4166项、完整lint／前后端类型、正式build（4015静态／4040 guard）、dry-run和真实workerd204通过；生产仅复核HTML+29静态匹配、health200、libraries500的配额现状，没有假报业务恢复。轻量step/progress和scheduled回填去掉反复全局汇总，operator完整统计仅稀疏检查并加跨进程读取次数上限。真实全schema本机D1：8项已处理回填full5025→light49行（约-99%）；生产原有(lib,path)索引，额外索引方案已撤回，无新增schema／索引DDL。

原job 3bb8f477-271f-4589-80f4-821f1b5362d1 保持：1557／2442物理完成，另4 pending待同job续；指纹1554／2487。原R2音频范围598771154字节，after尚未盘点，净节省未核定。3条旧size44／真实17684已备份、未修；恢复后必须音频SHA／大小核验、精确CAS与来源顺序修复。保留逻辑条目、文件名／目录／旧链接及权限，删除的是冗余物理音频副本。今日所有临时bridge/controller及TEMP key已清理，不能拿今日清理当明日新会话清理。

生产已有共享引用，禁止直接回到9eb14751等不兼容旧Worker；兼容回退仍为4f9d0521-c441-458e-936e-d160999782ca（源码50d2d1fc），仅应急，不能解除D1配额。新公网常规维护Worker方案被automatic approval拒绝，未创建、未换方式重试。事故前finalize-release.mjs已停用，最终数据须按实际源／元数据修正／真实R2盘点重新记录。

详见[当前发布与未完成状态](ui-audit/2026-11-06/shared-sound-release/RELEASE.md)、[故障记录](ui-audit/2026-11-06/shared-sound-release/incident-d1-quota/INCIDENT.md)、[续跑说明](ui-audit/2026-11-06/shared-sound-release/quota-recovery/NEXT_RUN.md)。历史进行时／未发布记录保留，不覆盖本条当前状态。

<!-- shared-sound-recovery:end -->


## 共享音效网页已发布，旧数据迁移进行中（2026-11-06，进行时记录）

用户本轮明确授权发布网页、回填旧音效SHA-256、将重复内容改成共享引用并删除冗余物理音频，补充主要目的是减少空间占用。网站已于北京时间14:13:16上线：源码37e521ce8cc65b405520fed6d9611a55ca190155（基线81c84e9a，保留最新官网搜索），Worker fbd11ee8-d4cf-42ee-83fa-baeea505d26f，deployment ba28f189-d82b-4eea-a17a-d6a9432e43d5接管100%。正式发布工作区是C:/Users/<user>/.codex/worktrees/shared-sound-release/osu-sound-library，不从主目录混合源码部署。

精确源码310套／4147项、lint／前后端类型／build（4015静态／4040 guard）／dry-run、真实workerd204项通过；生产49只读HTTP、29静态字节、首页PWA21组与真实官网搜索11组通过，已共享音频完整SHA／HEAD／Range canary通过。公众日志244、PWA v13；品牌、域名／OAuth、DB／R2绑定、*/15 cron及C++客户端保持。

**关键回退边界：生产已经有共享引用，禁止直接部署或回滚到9eb14751等不识别共享引用的旧Worker。** 已上传未切流的兼容回退版本4f9d0521-c441-458e-936e-d160999782ca，源码50d2d1fcf1f9c0210c9f13597b0a898b0ad6f86d（私有codex/shared-sound-compat）；只能使用共享引用兼容回退或向前修复。所有未来发布必须包含sharedSoundStorage及worker包装，不以旧AGENTS中的最新版本覆盖本条。

这是迁移进行时记录，尚不代表全量旧数据迁移完成或已核定总节省量。初始范围2487逻辑文件、2442个R2音频实体／598771154字节；维护任务3bb8f477-271f-4589-80f4-821f1b5362d1按持久账本续跑，保留逻辑条目与旧链接。临时preview遇到Error1102后按状态／租约核对恢复，当前采用12秒预算、单批最多4文件；公共Worker源码不变。临时控制无公网业务账号／角色变更，canonical不做未验证GC。最终结果以[本轮RELEASE](ui-audit/2026-11-06/shared-sound-release/RELEASE.md)及completion.json为准；详细进行时证据见deployment-confirmation.json、production-migration分段报告。


## 搜索栏查询osu!官网谱面发布（2026-11-06，已上线）

用户补充「让搜索栏也可以抓取搜索官网的图」，本轮将同一搜索栏扩展为按需查询osu!官网公开谱面，继续本会话“做好了就上线”的网页更新。独立发布源 be67e8238a1b21ab6973c3bf4a70a58108581da6 已同对象备份私有 origin/master 和 codex/official-beatmap-search；Worker 9eb14751-d94f-4df4-b746-b83729702196 经 deployment 607f4b4a-50e1-4843-ab47-930c4e2658c7 于北京时间 2026-11-06 12:31:13 接管100%，正式站 hitsoundbox.com。

搜索词500毫秒防抖后独立查询官网，支持曲名、歌手、谱师、官方标签和纯中文曲风／语言别名；按官网游标翻页，每页最多50张，组内按谱面集去重。站内结果保持在前，两个定位按钮仅滚动结果面板，搜索栏保持位置。官网慢、空或失败不阻塞站内结果，可独立重试；切词／清空／卸载／账号变化取消旧前端请求且拒绝迟到结果。官方来源、谱面状态、曲风／语言／前10标签和余数可见，试听、收藏、官网下载及编辑器操作复用原链路，官网上传者不冒充本站推荐人或站内主页用户。

服务端使用现有public scope凭据，固定官网API与可信媒体URL，不把查询结果写入全站内容索引，不将搜索词写入业务数据库。5分钟公开页内存缓存、128页／8MiB预算、2个不同在途请求、共享去重和独立等待者取消，12秒完整截止、4MiB正文边界、IP限流、缓存未命中全局45/min预算及429冷却。原站内scope和隐私规则保持；官网查询沿官网排序／语法，不承诺与本机多词AND完全相同。生产客户端断开向incoming signal的传播未证明，不作承诺；12秒截止独立有效，部署配置未改。

303文件／4060项完整单测、204/204真实workerd、完整lint／前后端类型／正式build（4015静态／4040 guard）和dry-run通过；最后面板定位修正后20项定向、完整lint、正式build、本机官网14项及首页/PWA20项再次通过。最终实图后的原生弹窗6／accepted，绑定入口 F00DFE8B45D8E2628DEA0E686883638F728FBC0DD3AF3FC7A6EDF1B40EB83D88。生产49项只读HTTP、29份JS/CSS/PWA资源字节、首页Edge20项及真实官网搜索11项通过，包括非本站推荐谱面、中文电子曲风、官网游标下一页、三视口与返回站内音效查询。生产普通异常／console／非统计请求失败／业务写和清理错误均0，既有Cloudflare统计CSP／关联失败单列。

公众日志242→243，旧242条完整；PWA v11→v12，控制及旧v11清理实测。品牌、首页整体加载／试听提速、依赖、域名／OAuth、DB/R2及*/15计划保持，没有手工迁移、生产登录／OAuth完成、上传或云保存。原dist在本轮previous-dist完整保留且逐项核验；原F主目录和C++客户端未修改。完整证据见 ui-audit/2026-11-06/official-beatmap-search/RELEASE.md。

## 谱面官方曲风与标签搜索发布（2026-11-06，已上线）

用户明确「抓取每张图的音乐类型的标签功能还没做吗？做好了就上线」，独立授权本轮网页发布。以最新线上 f4047b22 为基线定向整合昨日已验收的官方曲风／语言／标签抓取与谱面搜索；发布源 5edc931c1d23aee54bde83a03ea7909bff8382d1 已同对象备份私有 origin/master 和 codex/beatmap-tags-release。Worker 3d2038e1-2f93-4d90-b278-a3faae7bfa12 经 deployment a295c3c4-390d-431b-a722-e5ff54ea2e71 于北京时间 2026-11-06 11:51:20 接管100%，正式站 hitsoundbox.com。

支持标题、歌手、谱师、osu! 官方标签、曲风和语言，多词AND、中文曲风别名、20条独立分页及失败重试；搜索卡片直接展示曲风／语言／标签。历史谱面由原 */15 cron 每批最多8张、至少1秒间隔自动补全，带租约、退避和429保护；新推荐与已验证官网作品读取同步保存。只索引站内已知推荐、本人收藏及实际读取的玩家公开作品，元数据本身不赋予公开权限，不抓取全osu!。

精确源码301文件／4002项全量测试、完整lint、前后端类型、正式build（4015静态／4040 guard）、dry-run、真实workerd203/203、本机搜索10项及首页/PWA20项通过。修复合并时推荐读取等待新标签表的问题，首页快速读取继续独立；搜索卡片适配当前固定高度面板。生产49项只读HTTP、29份静态资源字节、Edge20项及真实标签搜索均通过。生产观察时公开推荐谱面集5张，官方元数据完整4张，剩余1张；具体API／Edge证据见 production-tags.json。12条既有Cloudflare统计CSP／关联失败单列，其余应用异常、普通console、请求失败、业务写和清理错误均0。

公众日志241→242、旧241条完整，PWA v10→v11，控制及旧v10清理实测。品牌、首页整体显示和试听提速、域名／OAuth、DB/R2与原定时计划保持；无手工迁移命令、生产登录／OAuth完成、上传或云保存。新增派生索引表由Worker幂等初始化，后台仅写入官方派生元数据。网站发布不替换C++客户端；旧验收记录保持历史状态。

入口SHA256 557D029B887E34ADCDADA03D6DF552C93FBFA15B69386EDAD7406BC9FC8A3831。完整证据见 ui-audit/2026-11-06/beatmap-tags-release/RELEASE.md。

> 本文件取代 2026-10-04「Sound Editor Phase 10 验收版」。旧版内容（五轨显示、
> 旧布局、旧键位表、旧测试计数 1064 项、Sound Lanes 性能基准等）已随
> 2026-10-05/06 的布局整改 v3、装饰统一与死代码清理大面积过时，不再具有参考价值。
> 项目现状总入口仍以 `AGENTS.md` 为准。

## 2.113 首页整体显示与试听提速发布（2026-11-05，已上线）

用户明确「都要同时加载，也加快音效播放时的加载速度」，并选择「目录和推荐都准备好后，整页一起显示」。本轮沿用同会话网页发布授权，发布源 74124918cc15c565cf3f4fbd928a8e6406d2b450 已同对象备份私有 origin/master 与 codex/home-ready-audio-speed。Worker 5d82a0e1-2fb4-41b7-b830-429760e31fcb 经 deployment 0a0ceac0-f21c-4778-b798-57117b51e809 于北京时间 2026-11-05 20:33:10 接管100%，正式网站 hitsoundbox.com。

目录与推荐仍并行请求，首次等两者及当前范围文件达到成功／错误终态后整页一起显示；12秒全局兜底也不露半页。同身份后台刷新保留可见页面，身份切换重置，失败可独立重试，当前社区文件等待15秒后显示错误并允许迟到恢复。帮助与教程同步。显式试听并行读取原始音频和波形缓存，可选IndexedDB读取总等待最多100毫秒；慢缓存按未命中继续，迟到结果不覆盖音频。原始Blob播放、波形／归一化算法、音量、鉴权、取消及缓存预算保持，未增加悬停或整库音频预下载。

精确最终298文件／3970项全量测试、完整lint／前端类型、正式build（4015静态／4040 guard）、dry-run及本机Edge17项通过。后端、依赖及部署配置未改，203项workerd沿用相同后端源码的有效证据。本轮实际截图后的原生反馈unanswered如实保留。2026-11-06完成生产49项只读HTTP、29份JS/CSS/PWA资源字节及Edge20项，涵盖三视口整页就绪和PWA v10控制／旧v9清理；12条既有Cloudflare统计CSP／关联失败单列，其余应用异常、普通console、请求失败、业务写和清理错误均0。

真实静音Edge受控A/B各两轮：旧标签页阻塞缓存升级时，点击到playing事件平均3241→333毫秒；正常缓存首次279→280毫秒，重复试听约6毫秒。样本、脚本、浏览器一致，下载人为延迟200毫秒，原始时长及音量保持；这些是本机特定缓存场景测量，不承诺所有网络的固定速度或扬声器可听延迟。

公众日志240→241，旧240条逐项保持；PWA v9→v10。品牌原字节、域名／OAuth、DB／R2、*/15 cron、旧域／preview禁用保持，无迁移命令、生产OAuth完成、上传或云保存。旧dist完整保存在本轮previous-dist（忽略不上传），未混入其他工作区或原生客户端改动。

入口SHA256 E2694663C09A6C72D32E7D27431BC0489A90F79D508F72BFC1B47F3C6EA53ED4。完整证据见 ui-audit/2026-11-05/home-ready-audio-speed/RELEASE.md。

## 2.112 首页慢加载修复发布（2026-11-05，已上线）

用户在同会话已授权网页发布后反馈首页看不到内容，随后明确「有了，但是加载很慢」。已作为该次发布的后续修复上线，发布源 0cf425d0afa444dcb70132299311fdb67e7bd33d 已同对象备份私有 origin/master 与 codex/home-loading-fix。Worker 8eae2872-b42f-46ed-8b03-565247c80cd6 经 deployment 3d8db2c3-2d80-449c-872d-90ed1d75bff8 于北京时间 2026-11-05 19:51:29 接管100%，正式网站 hitsoundbox.com。

首页不再等目录选择即可显示45条本地官方音效，音频仍仅在显式试听时读取；社区库和推荐各自显示加载／错误／独立重试，真实空结果才显示无推荐。两类元数据GET有15秒取消超时，不重放写操作；账号／范围／请求代次隔离保持，并修复库写入失效后的加载状态悬挂。GET/HEAD推荐和健康检查跳过不相关文件计数／分类／版本初始化，推荐comment兼容、鉴权／限流／安全头和其他路由门槛保持。

精确最终295文件／3942项全量测试、完整lint／前后端类型、正式build（4015静态／4040 guard）、真实workerd203/203和本机Edge15项通过。最后显示弹窗unanswered保持原记录，不冒充Yes；本轮上线依据为同会话网页发布及紧接着的加载问题修复。生产49项只读HTTP、29份JS/CSS/PWA资源字节及Edge17项通过，明确检查45条官方音效、真实社区库和推荐均出现。12条既有Cloudflare统计CSP／关联失败单列；应用异常、普通console、其余请求失败、业务写和清理错误均0。

公众日志239→240、旧239条完整；PWA v8→v9，控制及旧v8清理已实测。品牌、依赖、部署配置和DB/R2/OAuth／*/15 cron／旧域及preview禁用保持。无数据库迁移命令、生产OAuth完成、上传或云保存。本工作区旧dist完整保存于本轮previous-dist（忽略不上传）；未改其他工作区产品或原生客户端。真实网络与静态资源TTFB会波动，本轮不承诺固定加载秒数。

入口SHA256 E0398A76301E0D0B1219DD848B2ABA767FE0EBD1978ECAE99416315D4052EB13。完整记录见 ui-audit/2026-11-05/home-loading-fix/RELEASE.md。

## 2.111 首页介绍区删除发布（2026-11-05，已上线）

用户在本机删除效果验收后明确「发布网页」，本轮独立授权。发布源 0bb8ef701761bec94b02aca2e491394979a2b82f 已同对象备份私有 origin/master 与 codex/remove-home-intro-release。Worker 33e56b7f-e163-4a34-b416-f113fbf10b81 经 deployment 759120f0-c966-4b99-b495-e310efc0b85c 于北京时间 2026-11-05 19:16:37 接管 100%，正式网站 hitsoundbox.com。此前 acceptance.json 的未发布状态作为历史保留。

首页整块介绍（小字、大标题、说明及本区「打开编辑器」按钮）已删除，首页直接从搜索框开始。顶部常规编辑器入口、目录抽屉、玩家推荐及品牌保持；音效库标题使用 h1。公众日志 238→239，旧 238 条完整；PWA v7→v8。

精确发布树 293 文件／3895 项全量测试首跑通过，完整 lint、前后端类型、正式构建（4015 静态／4040 guard）、dry-run 和本机 Edge 14 项通过。生产 49 项只读 HTTP、29 份 JS/CSS/PWA 静态资源字节及 Edge 14 项通过，PWA v8 控制和 v7 缓存清理已实测。12 条既有 Cloudflare 统计 CSP／关联失败单列；应用异常、普通 console、其余请求失败、业务写和清理错误均 0。入口 SHA256 F2082E53079B114386CAEB7B1A2CBA19BEC4C842DCD8F81A2BEE6DF0BA0AE023。

后端、依赖及部署配置未改，203 项 workerd 沿用相同后端源码的有效证据；没有迁移、生产 OAuth 完成、上传或云保存。域名／OAuth、DB／R2、*/15 cron、旧域／preview 禁用保持。主目录 HEAD、索引、4799 份已登记产品／dist 状态及旧发布预览 dist 校验保持；主目录仍是混合旧版本，不得直接部署。今天尚未上线的谱面搜索和原生工作保持。

完整证据见 ui-audit/2026-11-05/remove-home-intro-release/RELEASE.md。

## 2.108 网页目录溢出修复发布（2026-11-01，已授权上线）

用户在本机原生验收 Yes 后明确「发布」，本轮独立授权。发布源 e4f4c5b55a4d8559c8d3dcc16ffe0a0571f8f59d 已同对象备份私有 origin/master 与 codex/web-library-overflow-release。Worker 8a2a1353-a9c5-417e-abd2-35137d49a600 经 deployment 0cee9f83-eb33-4d93-85d8-fa78f7c967ef 于北京时间 2026-11-01 22:51:55 接管 100%，正式网站 hitsoundbox.com。历史本机验收记录中的未发布／deploymentAuthorizedByChat:false 保留为当时状态，由本轮独立授权覆盖。

展开目录后网格自动行撑大、目录／文件面板覆盖玩家推荐区的问题已修复：限定可收缩的网格行，内容在面板内部滚动；手机目录抽屉保持。公众日志 237→238，旧 237 条逐项完整；PWA v6→v7。原 Logo、字标、favicon、官方库徽章与 PWA 图标保持。

本轮精确发布源码 293 文件／3895 项首跑全过，完整 lint、前后端类型、正式构建（4015 静态／4040 guard）、dry-run 与本机 Edge 16 组通过。后端、依赖和部署配置未改，203 项 workerd 复用同源码有效证据。生产 49 项只读 HTTP、29 份静态资源字节比对、Edge 16 组全部通过；10 条既有 Cloudflare 统计 CSP 单列，应用异常／普通 console／其余请求失败／业务写均为 0。真实生产读取及音频加载已使用，播放统计在浏览器本机模拟。

无迁移、生产 OAuth 完成、上传或云保存。域名／OAuth、DB／R2、*/15 cron、旧域及预览禁用保持。原工作区 HEAD／索引／根 dist、其他工作、旧预览及历史验收保持。原混合目录产品仍早于当前线上版本（日志 233／PWA v4），本轮只定向同步已验收 CSS、交接与审计记录；不得从该混合目录直接发布。

完整记录见 ui-audit/2026-11-01/web-library-overflow-release/RELEASE.md。

## 2.99 首页 UI 发布（2026-10-29，已授权上线）

用户明确「发布，但不影响目前的网站logo图标，只发布UI」，本轮原生界面验收于北京时间 2026-10-29 23:28:11 返回 6／Yes。发布源 5cfa4c02dac8cfbefc9cdbe4ce92a3d370c39b80 已同对象备份私有 origin/master 与 codex/home-ui-release。Worker d0e62b94-e697-41c1-b3a3-dc0e96c0e373 经 deployment c215900c-a818-4e96-ae45-762b44e812be 于北京时间 2026-10-29 23:30:27 接管 100%，正式站 hitsoundbox.com。

上线首页精简介绍、全宽搜索、独立目录／列表面板、手机目录抽屉及推荐卡片视觉。保持被删除的大图和「浏览音效」入口不出现，原声波 Logo、字标、favicon、官方库徽章和 PWA 图标保持原字节／原图形。复用原搜索、目录数据、排序、播放、收藏、下载、个人主页和编辑器链路；帮助／引导同步。公众日志 236→237，旧条目完整；PWA v5→v6。

精确 293 文件／3895 测试、完整 lint、前后端类型、正式 build（4015 静态／4040 guard）、dry-run 和本机 Edge 12 组通过。生产 49 HTTP、29 资源字节与 Edge 12 组通过；6 条既有统计 CSP 单列，其余页面异常／普通 console／资源失败／业务写 0。测试触发的播放统计在浏览器本机模拟，无生产写入。品牌文件和生产图标逐项哈希一致。后端／依赖／部署配置未改，203 workerd 沿用同源码有效证据；无迁移或生产 OAuth 完成、上传、云保存。

原工作区 HEAD／索引／根 dist、其它工作和旧预览保持。独立发布源码及完整证据保留于发布分支，本轮交接与证据定向同步原工作区；不从混合目录部署。完整见 TEST_REPORT §2.99 与 ui-audit/2026-10-29/home-ui-release/RELEASE.md。

## 2.98 编辑器修正与统一标识发布（2026-10-29，已授权上线）

用户在两轮本机验收 Yes 后明确「发布」，本轮聊天独立授权。发布源 f548934d9d258dc2bc2ef0e608f7b8a5ac13d54a 已按同一 Git 对象备份私有 origin/master 与 codex/editor-ui-release。Worker 4e750309-fc9b-489a-9e55-f2af8bb2569e 经 deployment 5e4d2503-9a4a-4e5d-9d5e-59f770e3f8df 于北京时间 2026-10-29 17:45:33 接管 100%，正式站 hitsoundbox.com。

上线难度／视图菜单跟随实际入口、移除左上角重复难度、返回原站内页面并保留筛选／滚动、链接框单层高亮、引导进度／操作分行、仅首页／工坊／日志的导航、全站共用声波 Logo／字标／标签与应用图标，以及官方音效库徽章。补齐 320px 匿名管理页登录入口留白。原快捷键、离开守卫与草稿语义保持。

精确发布包 293／3895、完整 lint、前后端类型、正式 build（4015 静态／4040 guard）、dry-run 和本机 Edge 14 组通过。生产 49 HTTP、29 份资源字节与匿名 Edge 15 组通过，涵盖菜单／返回／导出字节／刷新、七页三视口标识、匿名登录、PWA v4→v5 旧缓存清理和引导分行。32 条既有统计 CSP 单列，其余页面异常／console／站外请求／业务写均 0。

公众日志 233→236，旧 233 条逐项保持；17:33:51 是文案记录时间，不是部署时刻。PWA v4→v5。后端／依赖／部署配置未改，203 workerd 沿用相同源码有效证据；无迁移或生产 OAuth 完成、上传、云保存。域名／OAuth、DB／R2、*/15 cron 与旧域／预览禁用保持。原混合目录 HEAD／索引／dist、主发布工作树根 dist、旧预览与草稿保持。

见 TEST_REPORT §2.98 和 ui-audit/2026-10-29/editor-followups-release/RELEASE.md；原生验收原件及历史未发布记录不改写。

## 2.97 引导排版、导航精简与统一标识（2026-10-29，本机已验收，未发布）

实际截图展示后，原生弹窗于北京时间 2026-10-29 17:22:12 返回 6／Yes，已验收本轮四项修正，不含发布授权。入口 SHA256 4BD4D477A2E88998C0052034DBDA90F990F61563AA892E91FC29E315D4DD0553。

用户追加引导圆点与跳过重叠、精简编辑器导航（最后更正为「首页」）、全站采用编辑器 Logo（含标签图标），以及改进官方音效库头像。进度／操作分两排，圆点可换行并显示步骤数；前后步、跳过、完成与键盘保留。导航仅有首页／音效工坊／更新日志，帮助与教程同步。

新增共享 BrandLogo，公共导航与编辑器采用相同粉色 AudioLines 声波与 HitsoundBox 字标，路由标题、初始标题、应用名称和日志页落款同步。标签 SVG、192／512 PNG 同源矢量，PWA 缓存 v4→v5，标签链接带版本。官方库为深紫灰／浅粉声波徽章，保留 /osu-cookie.svg 兼容路径。窄屏保留图形并调整横向留白，导航／上传／账号／匿名登录入口完整。

293 文件／3895 项完整单测、完整 lint、前端 app／node 类型与独立正式 build 通过（4015 静态／4040 guard）。Edge 引导／导航 9 组通过：1440／320 鼠标、390／320 触屏、编辑器全 13 步、四页共用引导与三项导航。之后仅调公共顶栏窄屏 CSS 并重建，最终品牌 5 组通过，覆盖七页 × 三视口、320 匿名登录与真实 PWA v5 激活控制。应用异常／console／站外请求／业务写为 0；测试框架主动阻止 SW 的提示单列。

同一预览 http://127.0.0.1:63627/editor 已更新，入口及 6 份品牌／PWA 资源与 build-final 字节一致，保留相同 origin 草稿。原五项修正、旧构建和验收保持；HEAD／索引、根 dist、原混合工作区与其他旧预览未改。未提交／推送／发布，无后端／依赖／部署配置或迁移变化。线上仍为 18f4bf05-32e8-4d7a-b5da-843e1cbee2f6／PWA v4，公众日志 233 未变。

证据见 ui-audit/2026-10-29/editor-tutorial-navigation/VERIFICATION.md、source-manifest.json、browser03/result.json、brand-browser06/result.json 与 acceptance.json。

动画测量、夹具及窄屏修正的失败证据完整保留，见本轮 VERIFICATION。

## 2.96 编辑器菜单、导航与焦点修正（2026-10-29，本机已验收，未发布）

实际截图展示后，原生弹窗于北京时间 2026-10-29 16:46:30 返回 6／Yes，明确验收本轮五项修正；不含发布授权。入口 SHA256 A56AECD2AB561217D2C59FC4EA96E31E1D78AD6885A3C6524DCA05BA9E02C5D3。

按用户连续反馈修正难度／视图弹层、主页入口、返回来源和链接高亮：左上角重复难度菜单移除，当前难度点击及 Ctrl+O 均锚定当前难度按钮；右侧布局与左侧视图分别锚定实际点击处，窗口／触屏视口变化时跟随。主页使用既有首页导航并清空筛选；返回使用进入编辑器时记录的站内历史，保留查询、筛选和滚动位置，先过离开守卫，再消费一次已确认历史返回，直接打开无来源则回首页。链接框仅由外容器绘制品牌粉高亮。帮助、教程与 UI 说明同步。

本轮 293 文件／3895 项全量单测通过；随后 ref 接线与回焦回调的 lint 修订后，相关 7 文件／190 项、完整 lint、前端 app／node 类型和最终独立正式 build 通过（4015 静态／4040 guard）。最终包真实 Edge 新增需求 9 组及模块／原交互 8 组通过；本轮前一候选包原编辑功能另 9 组通过。最终 17 组异常／console／外部请求／业务写均 0，涵盖取消离开、只提示一次、前进／刷新后草稿导出字节、来源 URL／筛选／滚动、工坊、直接打开、320／390 触屏。

仅修改当前 codex/editor-ui-release 工作树；HEAD／索引未改，未提交、推送或发布。根 dist、原混合工作区、旧预览与用户草稿保持。后端／依赖／部署配置未改，未重跑 workerd 或生产检查。线上仍是上一轮 18f4bf05-32e8-4d7a-b5da-843e1cbee2f6；PWA v4、公开日志 233 保持。

预览 http://127.0.0.1:63627/editor ，HTTP 200 且入口与本轮构建字节相同。证据见 ui-audit/2026-10-29/editor-ui-followups/VERIFICATION.md、source-manifest.json、focused05/result.json、modules02/result.json 与 acceptance.json。

失败迭代和验证夹具修正均保留于本轮 VERIFICATION，不称全首跑；既有生产发布与此前验收记录不改写。

## 2.95 编辑器统一配色、模块化界面与导航发布（2026-10-29，已授权上线）

用户在配色修订后明确「发布」，独立授权本次上线；下方未发布状态为历史，原生 unanswered 不改写。独立 codex/editor-ui-release 发布源 8dd7c287a8b614bc8949cd13d1cddf7773cf73e6 已按同一 Git 对象备份私有 origin/master 与发布分支。Worker 18f4bf05-32e8-4d7a-b5da-843e1cbee2f6 于北京时间 2026-10-29 15:30:15 接管 100%，正式网站 hitsoundbox.com。

上线项目统一的紫灰／品牌粉配色、模块化展示、可停靠／浮动／缩放面板、工坊／更新日志导航、Ctrl+O 难度菜单，以及当前预览已有的音效影响预览、本机／云端结果和撤销名称。原整曲循环保留，已取消的片段循环、提前一拍与实际音效详情不恢复。

精确包 292 文件／3884 项、完整 lint、前后端类型、正式 build（4015 静态／4040 guard）、dry-run 和本机 Edge 19 组通过。生产 47 HTTP、27 份静态资源字节及 Edge 10 组通过；5 条既有统计 CSP 单列，其余页面异常／console／业务写 0。导航返回和刷新后修改字节保持、320／390 触屏、面板与 PWA v4 已实测。

公众日志 230→233，旧 230 条完整；PWA v3→v4。无后端／依赖／部署配置变化或迁移，203 workerd 沿用相同源码有效证据；无生产 OAuth 完成、上传或云保存。域名／OAuth、DB／R2、*/15 cron 和旧域／预览禁用保持。原目录 HEAD／索引／根 dist、其它工作、旧预览和草稿保持；仅定向同步发布配套与交接。

详见 TEST_REPORT §2.95 与 ui-audit/2026-10-29/editor-ui-redesign/release/RELEASE.md。

## 2.94 编辑器配色与全站统一（2026-10-29，本机完成，未发布）

最终实图后的原生 60 秒验收于北京时间 15:08:18 返回 -1／unanswered，保持待确认，不授权发布；验收入口 `78859777…` 与下列最终构建一致。

按用户追加要求采用首页／更新日志的紫灰中性色与 #FF66AB 品牌粉；播放／循环激活、菜单、选择和焦点统一，保存／警告保持语义色。只改 5 份 CSS，上一轮 10 个相关 TS／TSX 哈希完全一致，不改业务行为。

本轮独立正式 build（4015 静态／4040 guard）、完整 lint 与真实 Edge 8 组通过；导航取消／保留草稿／工坊和日志往返、实际导出字节、面板操作、桌面／320／390 触屏覆盖，异常／console／外部请求／业务写 0。跨页计算样式核验核心六项色值完全一致；主要文字四组对比度均大于 4.5。3884 项单测和类型检查复用上一轮证据，本轮未重跑。预览 52742/editor 返回新入口 `7885977745C47DA416D02E5E35FEC086112CFFF8DF9C34A9C49EC5519D65AA83`，与构建字节一致。

Figma 原文件就地调色，5 状态／19 组件／64 实例保持，21 变量，字体断言与实图检查通过；新原生本地副本 `HitsoundBox-editor-ui-brand.fig` 192510 字节。桌面 reconnect 仍在，云同步未确认。旧构建、旧验收、根 dist、引用／索引与其他预览保持，未提交／推送／部署。独立验收与全部证据见 `ui-audit/2026-10-29/editor-ui-redesign/color-alignment/`。

## 2.93 模块化编辑器 UI 与站内导航（2026-10-29，本机完成，未发布）

最终实际截图展示后，原生 60 秒弹窗于北京时间 14:50:49 返回 -1／unanswered，保持待验收，不继承旧 Yes，不含发布授权；入口 `C27396C9…` 与下列最终包一致。

用户要求完整保留现有编辑功能并重设计外观／交互，追加工坊和更新日志跳转。新增展示组件、语义主题变量与分区样式；保留原控制器／模型／音频／历史／保存与面板布局状态。品牌导航使用现有离开守卫，点击难度名称和布局图标复用现有菜单；帮助与教程同步。

最终精确源码：292 文件／3884 项 Vitest、完整 ESLint、app／node TypeScript、独立正式 build 通过（4015 静态资源、4040 文件守卫）。真实 Edge 原功能 9 组与模块交互 8 组通过；实际导出、撤销、重做、离页返回与刷新导出字节比对正确，320／390 与 1280／1440／1600 视口覆盖。最终异常／普通 console／外部请求／真实业务写均为 0；本机模拟云失败的预期 503 单列。后端未变，未重跑 workerd，无生产操作。

沙箱临时模块 ENOENT、教程断言／文案超长、开发 StrictMode 诊断、首轮导航模态焦点与手机重复打开失败均保留，修复后重新验证。正式包入口 `C27396C9CB99FDFDA59ACE73F816C20078D83A2B81FA1BCAB08F4B3913010952`，本机 `http://127.0.0.1:52742/editor`。根 dist、旧预览、引用／索引和其他工作未重置；无提交／推送／部署。验收以本轮 `acceptance.json` 为准。

Figma 文件 `Z4DXuzpgsGVVtxP4WenGGm`：5 个状态、19 组件、64 实例、393 原生文字、18 变量；MCP 限额后经桌面插件创建。桌面仍有 reconnect 提示，云同步未确认；已原生导出 `HitsoundBox-editor-ui.fig`，193480 字节。详情及日志、截图、源码快照见 `ui-audit/2026-10-29/editor-ui-redesign/VERIFICATION.md`。

## 2.92 Ctrl+O 难度菜单与移除片段循环（2026-10-29，本机已验收，未发布）

最终实图原生验收于北京时间 13:55:25 返回 6／Yes，对应最终入口 `41CD6C47…`，明确本轮改动范围；不继承前版 Yes，不含发布授权。

取消新增选区／A-B 循环及提前一拍，恢复原整曲循环；五份音频源码及四份测试与最初备份哈希一致。Ctrl+O 接原快捷键系统打开难度菜单，可改键，方向键／Home／End 导航、Enter／Space 确认、Esc 关闭并还原焦点；输入／弹窗／加载和长按保护保持。范围预览／保存状态／撤销名称保持，音效详情不恢复。

删九项片段循环测试、加三项快捷键回归；292 文件／3884 项通过。全量后补齐恢复原整曲循环在切难度时的状态保持，相关四份／149 项再通过。完整 lint、前端 app/node 类型、独立正式 build（4015 静态／4040 guard）通过；后端未改未重跑。最终真实 Edge 九组覆盖三难度／实际循环／键盘切换往返保持修改／UI 改键与刷新／输入保护／空工程／390/320px／本机模拟云端状态，异常／非预期 console／站外及未拦截写均 0，模拟 503 单列。

首次定向测试默认临时目录 SSR ENOENT、两次浏览器核验脚本定位失败均保留；专用 TMP 与修正脚本后通过，不称全首跑。预览 52715/editor，HTTP 200 且入口 SHA256 `41CD6C47BF86BD78FE5BE2B3F0756EC5506DF3D08792919C74D098A3B890AAF9` 与构建一致。旧构建／验收、HEAD／索引／根 dist／其它工作保持，未提交／推送／部署。本轮实际截图与原生验收单列，见 `ui-audit/2026-10-29/editor-usability/difficulty-shortcut/VERIFICATION.md`、`source-manifest.json`、`browser03/result.json` 和 `acceptance.json`。

## 2.91 编辑器移除实际音效详情（2026-10-29，本机已验收，未发布）

按用户最新要求移除详情入口、组件、专属解析／样式和帮助／教程说明，恢复原播放解析器；其余四项改进保持。四项已取消功能的测试移除，最终 292 文件／3890 项、完整 ESLint、前端 app/node 类型、独立正式 build（4015 静态／4040 guard）与真实 Edge 8 组首跑通过。后端未改，未重跑后端类型或 workerd。

浏览器验证详情入口不存在，原范围预览／导出、撤销名称、真实音轨循环／变速／拖动、导入／难度切换／刷新、390/320px 与保存状态分支保持。云端仅本机拦截模拟；页面异常、非预期 console、站外请求及未拦截写均 0，主动模拟 503 单列。

实际桌面／手机截图展示后，原生弹窗于北京时间 13:37:51 返回 6／Yes，入口 SHA256 `DAEB2F1FE17C9A1422E723A04DCF5A10550AD6F15A4375E921288DD0A87EF951`。52715/editor 已更新、HTTP 200 且字节一致；仅更换本轮已核对进程，其他预览保持。旧构建与原 unanswered 不改写；HEAD／索引／根 dist／其它改动及草稿保持，未提交／推送／发布。详见 `ui-audit/2026-10-29/editor-usability/no-sound-details/VERIFICATION.md`、`source-manifest.json`、`browser01/result.json` 与 `acceptance.json`。

## 2.90 编辑器易用性五项（2026-10-29，本机完成，待验收，未发布）

按用户确认实施序号影响预览、选区／A-B 循环与提前一拍、常驻难度／本机和云端保存结果、实际解析音效详情、撤销／重做操作名称；补帮助与教程。回执按实际结果隔离工程、版本、模型和账号；主音轨与事件排程共用循环边界，短滑条保留自身终点，变速终点使用渲染线程静音。

新增 22 项，292 文件／3894 项通过；完整 lint、前端 app/node 与后端类型检查通过。独立正式构建复制 4015 静态资源、4040 guard 通过，根 dist 未写。最后只微调 320px 循环按钮单行排版，相关 33 项回归再过。最终真实 Edge 8 组通过：导入／保存显示、预览不改导出、应用撤销重做及详情、真实音轨循环停止、预备拍／变速／拖动取消、难度与刷新、390/320px、云端失败重试与上传时编辑。页面异常／非预期 console／站外／未拦截写均 0；主动模拟 503 单列，非真实生产云写。

初次 Vitest 沙箱临时目录、测试夹具、教程与空范围画布调用、重复 import 构建、Edge 沙箱启动和浏览器脚本偏移／模拟登录等迭代失败均保留；不称全首跑。后端业务本轮未改，未重跑 workerd。未提交／推送／部署，HEAD 仍 aeeeb5e，既有工作与旧预览／草稿保持。最终入口哈希与源码清单见 `ui-audit/2026-10-29/editor-usability/source-manifest.json`；预览 http://127.0.0.1:52715/editor ，详见该目录 `VERIFICATION.md` 与 `browser06/result.json`。实图展示后的原生验收独立记录于 `acceptance.json`，不视为发布授权。

最终截图展示后，原生 60 秒验收于北京时间 12:15:54 返回 -1／unanswered，仍待验收。交付末尾沙箱无法访问本机回环及查看外部进程而误判退出；重启 EADDRINUSE 后在服务所在环境确认原 PID 36712 一直运行，预览 HTTP 200、哈希与最终构建完全一致。33 份源码／测试清单无哈希变化，未重新修改产品代码。

## 2.89 推荐人主页入口发布（2026-10-29，已授权上线）

用户在原生验收 Yes 后明确「发布」，授权单独记录。独立 codex/recommendation-profile-release 发布源 442bc6567feefdf02e85662fc1821cd942faba24 已按同一 Git 对象备份私有 origin/master 与发布分支。Worker cba8f0ff-ea43-45dd-963c-71622c5182a3 于北京时间 2026-10-29 10:55:43 接管 100%，正式网站 hitsoundbox.com。

首页及旧版推荐卡片的头像／名字可进入对应站内玩家主页，后端列表与单条读取补齐 owner_osu_id，旧响应缺失则仅展示；帮助／引导同步。PWA v2→v3，公众日志 229→230，旧条目完整保持。精确发布包 291／3872、完整 lint／前后端类型／build／4040 guard／dry-run 和本机 Edge 12 组通过；后端 73 份源码／配置与已通过 203 项 workerd 的实施树一致，复用有效证据。生产 47 HTTP、27 份静态字节及 Edge 12 组通过；5 条既有统计 CSP 单列，其余页面异常／console／业务写 0。首轮功能操作全过，最终断言因核验脚本在 about:blank 读取 localStorage 失败；独立复现、只修脚本后通过，失败证据保留。

无迁移、生产 OAuth 完成或业务写入。域名／OAuth、DB／R2、*/15 cron 及旧域／预览禁用保持。原工作区 HEAD／索引／dist、旧预览及用户草稿保持；仅同步本轮发布配套与交接。详见 TEST_REPORT §2.89 与 ui-audit/2026-10-29/recommendation-profile-release/RELEASE.md。

## 2.88 推荐人主页入口（2026-10-29，本机已验收，未发布）

用户要求玩家推荐谱面的推荐人能进入对应主页。头像与名称共享真实 `/user/<osuId>` 链接，普通点击进入现有路由，保留修饰键／中键和键盘行为；手机触控区至少 44px。后端推荐列表与单条读取统一返回 `owner_osu_id`，旧响应缺失或无效时仅展示，不回退到内部账号编号；帮助／引导同步。

新增 6 项回归；实施前 5 项按预期失败，实施后定向 5 文件／69 项及全量 291 文件／3872 项通过。完整 ESLint、前后端类型、独立正式构建（4015 静态／4040 guard）通过；真实 workerd 203／203，增加创建、列表、公开主页的真实 osu! ID 断言。首轮 smoke 被沙箱本机回环 EACCES 阻止，放行本机运行后通过，原失败日志保留。

真实 Edge 10 组首跑通过：头像／名字、前进后退、Tab／Enter 与可见焦点、Ctrl 新标签、无 ID 回退、收藏独立、试听离页停止、390／320px 触屏及长名。页面异常／控制台错误／站外请求均 0，浏览器使用本机示例 API，后端使用内存 D1／R2；无生产业务写或 OAuth。实际截图见本轮证据目录，原生验收结果单列 `acceptance.json`，未答复不当作通过。

构建在 `ui-audit/2026-10-29/recommendation-profile-links/build`；原工作区 HEAD／索引／根 dist 与既有业务改动核对未变。实图展示后，原生弹窗于北京时间 10:41:10 返回 6／Yes，已验收本机效果；入口 SHA256 `30c0e1a135da7403b87a26fd888ff1cf2852e7a6d1d2a2029753c7f433869fe4`，预览 `http://127.0.0.1:63007`。无迁移、依赖或部署配置变更；未提交／推送／发布。完整证据与源码范围见该目录 `VERIFICATION.md`。

## 2.87 五项审查修复与页面加载恢复发布（2026-10-29，已授权上线）

用户在本机修复交付后明确「发布」，授权单独留档，原生 unanswered 保持。独立 codex/project-fixes-release 源 e70d09a7b753cd53520583a176b7b601390c46f6 已按同一对象备份私有 origin/master 与发布分支。Worker c83bb15a-ca29-461f-ad00-90f476c22bdd 于北京时间 2026-10-29 10:20:32 接管 100%，hitsoundbox.com、OAuth、DB/R2 绑定、*/15 cron 及旧域／预览禁用配置保持。

上线工坊结构撤销保留调音、跨页库导航、筛选搜索恢复、缺失音频 ZIP 中断与错误回退组件修复，并包含已核验页面分包恢复。PWA v1→v2；公众日志 226→229，旧内容逐项保持，10:07:26 为记录时间。精确树 290／3866、lint／类型／build／4040 guard／dry-run 与本机 Edge 12 组通过；后端沿用本轮相同源码的 203 workerd 结果。生产 42 HTTP、27 资源字节与匿名 Edge 10 组首跑通过；6 条既有统计 CSP 单列，其它异常／console／业务写 0。无生产登录、OAuth 完成、业务写探测或迁移。原工作区 HEAD、索引、dist、旧预览和草稿保持。见 TEST_REPORT §2.87 与 ui-audit/2026-10-29/project-release/RELEASE.md。

## 2.86 当前项目五项审查问题修复（2026-10-29，本机完成，未发布）

用户在审查报告后明确「修正」。在当前 `devin/chunk-load-recovery` 工作区修复：工坊结构撤销覆盖后续调音；跨页打开库被首页 URL 恢复重置；搜索词与筛选同时恢复取消搜索；ZIP 跳过缺失登记音频；错误回退组件 lint 失败。相关导航入口、离开守卫与收藏文件选择一并接入，保留原分包恢复改动。未提交／推送／部署，未改根目录 dist、部署配置、依赖、采样或公众日志。

最终 290 文件／3866 项（新增 17 项）、完整 ESLint、前后端类型、正式 build（4015 静态／4040 guard）及真实 workerd 203／203 通过。Edge 桌面／390px 共 11 组通过：跨页库导航与前进后退、筛选搜索深链、工坊撤销／重做／刷新保留调音、恢复组件故障注入。正常业务异常／console／站外请求／业务写 0；故意隐藏分包产生 3 条预期 console 单列。首轮类型与 lint 失败记录保留，最终通过。实际截图与交付验收状态见 `ui-audit/2026-10-29/project-fixes/VERIFICATION.md` 和 `acceptance.json`，不沿用旧验收或发布授权。

## 2.85 易用性与功能建议发布（2026-10-23，已授权上线）

用户明确「发布」，后续说明「语言不要管」；本轮上线除英文／多语言外的全部建议。发布源 `pi/usability-batch1` `3fd9cf8`（`11bc812`、`1576137`、`9b713b1`、`962515d`、`cbb9781`、`3fd9cf8`），同 Git 对象已推送 Private `origin/master` 与 `origin/pi/usability-batch1`。Worker `osu-sound-library` 主版本 `21fb23b5-0ac4-42fa-bae9-b226c5ea74d2` 经 deployment `2026-10-23T11:29:21.469Z`／北京时间 19:29:21 接管 100%；补丁源 `50ee21d` 以版本 `66ba07f0-0251-4f51-90c9-3028ee96db86`／deployment `2026-10-23T11:41:17.911Z`（19:41:17）；教程修复源 `883b999` 以版本 `a51d1851-8664-4aa5-a9bd-4b7fd39803e6`／deployment `2026-10-23T12:01:35.919Z`（20:01:35）接管 100%；`hitsoundbox.com`、旧域 404 和 `*/15` cron 保持，上一版本 `cfdc321f-71d9-4215-94ff-4b0a32b44528`。

功能：音效库详情（评分／评论／回复／版本／整库 ZIP）、卡片整库下载；搜索按空格分词并命中文件名／路径／文件标签，库标签、时长筛选与时长排序，文件 50 条一页加载更多；库／用户／目录／搜索／筛选深链、登录回跳与复制链接；文件标签；列表时长／排序、`/`／Ctrl/Cmd+K、上下键与回车；编辑器条目「+」加入音效组、谱面音效组导入本机 WAV/OGG/MP3；工坊 5 步引导、结构撤销／重做与轨道换序；库主单文件替换／重命名／追加／删除；PWA manifest、192／512 图标和静态壳 service worker。英文／多语言未做。

公开功能基线 `3fd9cf8`、补丁 `50ee21d`、最终教程修复 `883b999`：**286 文件／3842 项** vitest 全过；`npm run lint` 过；正式 build 过（4015 正式静态／4040 文件 guard）；前后端类型检查过；真实 workerd smoke 203／203。生产静态 27／27（23 JS/CSS＋4 PWA 文件）与本机 dist 字节一致，最终生产 index SHA256 `b3f038b42456a557d7ff311714bf3c74ef99cdc1175b71f16a0d19e59041e20d` 与本地一致。

生产 HTTP 15 组：健康／设置／索引／目录／库详情／评论／用户主页／搜索 offset 0 与 50／分词查询／整库 ZIP HEAD／音频 HEAD／更新日志通过；未登录 owner 单文件接口 401，无写入。生产匿名浏览器全新上下文核验首页、Lasse 目录、8 条音效的时长列与排序、库详情、复制链接、搜索「50+」与加载更多、六条新公众日志、PWA SW 激活并控制页面（缓存 `osl-pwa-v1`）、编辑器「导入本机音效」和工坊结构撤销入口；应用异常／业务写 0。补丁 `50ee21d` 修复音效列表排序菜单在深色页面的可读性：首页 `select`／`option` 使用 `color-scheme: dark` 与深色选项背景；生产计算样式 `color-scheme=dark`、选项背景 `rgb(19,19,24)`、文字 `rgb(245,243,247)`，27／27 资源仍一致。教程补丁 `883b999` 修复引导不自动滚动：此前把裁到视口的高亮洞当成完整可见，目标顶部已在视口外时误判不滚动；改用未裁切留白矩形，高于视口八成从顶部对齐，普通目标最小滚动。首页、个人主页、工坊实测滚动，编辑器共用同一引擎；新增 3 项纯逻辑回归。既有 `static.cloudflareinsights.com` 统计脚本 CSP 拦截仍单列，不是本轮引入。未做生产 OAuth 完成、上传、评分／评论写入、云保存、删除、备份恢复或迁移；普通 GET 可更新限流／懒建状态。

边界：搜索仍为「50+ 加载更多」，没有额外 `COUNT(*)`；单文件维护采用整库复制、临时约双倍空间，默认 50MiB 下大库会明确提示存储不足，小库已在本机通过替换／重命名／追加／删除；未做英文／多语言。回退优先前向修复；上一版本 `cfdc321f`，不要混用新 PWA 静态／客户端缓存与旧 Worker，已用单文件维护产生数据时旧 Worker 不认识新入口。日志 219→226：六条功能记录 19:25:00，教程滚动修复 19:58:00；均为记录时间，不是部署时刻。主目录只定向同步文档与日志，旧引用／索引、其它工作、旧预览／草稿和 dist 保持。证据见 `ui-audit/2026-10-23/usability-release/RELEASE.md`、production-http.json、production-assets.json 与 production-index.html。

## 2.84 编辑器网格与快捷键发布（2026-10-22，已授权上线）

用户最新明确「发布」，覆盖方形网格、左侧／菜单开关、G切换大小、Shift+G开关、可改键／帮助和公众日志。发布授权独立来自聊天，保留此前各原生unanswered，不伪造Yes。独立pi/editor-position-grid基于Private414fd12，发布源91791f7d2fd7a136dcea2862372990e52fc5101e已同对象备份Private。Worker b7206536-c519-4020-96f3-e3f53755be8d通过deployment fb428397-432a-46da-a55c-569b9d5bb74e于2026-10-22T14:47:36.04611Z／北京时间22:47:36接管100%。

最终269文件／3729项、完整ESLint／前后端类型、正式build／4011静态／4037guard与dry-run通过；后端未变，不重跑workerd，203组沿用上一包有效证据。本机最终Edge十四组、生产58项只读HTTP及24份JS／CSS直接按字节一致、真实匿名Edge十四组首跑通过。线上真实核验网格／侧栏／G／Shift+G、实际改T后原键失效与恢复、Space／Enter、390px触屏、吸附／自由拖动导出坐标、一次撤销、刷新、219日志逐项顺序及工坊加载。取消组实际Esc，失焦由单测覆盖。5条既有统计CSP和5关联失败单列，应用异常／普通console／非统计资源失败／业务写0；合成谱面仅浏览器本机，无生产OAuth／上传／云保存／删除或手工迁移，普通GET可更新限流／懒建状态。

日志218→219旧218逐项不变，22:38:22为文案记录而非上线时间。首次部署列表超时、忽略目录git add提示及真实导出.osu空字段触发空白检查的记录保留；产品源码／测试空白检查通过，不清洗导出证据。上传17资源／复用4019，无部署重试。域名／OAuth、*/15 cron、旧域／预览禁用、依赖和正式采样不改，回退保留新旧封面、schema3、工坊GC、地图pin与维护恢复身份保护。主目录仅定向同步本轮源码／测试／日志及交接，原引用／索引／dist、其它工作、旧预览／草稿保持。完整见`ui-audit/2026-10-22/editor-position-grid/RELEASE.md`、production-http.json与production01/result.json。

## 2.83 编辑器方形位置网格（2026-10-22，本机完成，待验收，未发布）

**最新网格开关快捷键追加**：用户要求开关也有快捷键，默认Shift+G，G大小／Ctrl+G保持，现有ShortcutManager可改键，与侧栏／菜单共用开关并同步键位提示。最终269／3729、完整src／tests ESLint、正式build／4011静态／4037guard与真实Edge十二组首跑通过；新组覆盖开关不改间距／谱面、输入／弹窗／非连发、真实改T后原键失效与菜单／图标提示同步及恢复默认，旧十一组保持，页面／console／站外／业务写0。实图展示后独立原生60秒unanswered，未验收、不发布；主目录四份源码／测试定向同步，原引用／索引／dist不动，见本轮`TOGGLE_SHORTCUT.md`。

**最新左侧开关追加**：用户要求网格开关做到左侧图标栏，已在物件模式New Combo下增加网格按钮，粉色为开，菜单同步、G保持。只修改EditorView／helpContent；新按钮Space／Enter局部阻冒泡以保留原生点击，首轮被全局播放快捷键截走的失败已修并留证。最终269／3728、完整ESLint、正式build／4011静态／4037guard、实际Edge十一组通过；新增鼠标／Space／Enter开关与菜单双向同步／导出不变，390px触屏新增点按，旧G和吸附回归均通过，页面／console／站外／业务写0。实图展示后独立原生60秒unanswered，未验收、不发布；见本轮`SIDEBAR_TOGGLE.md`，主目录两份源码定向同步，dist和其它工作保持。

**最新G快捷键追加**：用户明确加G快速切换大小，已通过现有可改键系统接入，与菜单共用4／8／16／32循环；保留Ctrl+G、不自动开启关闭中的网格，输入框／弹窗与长按保护保持。最终独立269／3728、完整ESLint、正式build／4011静态／4037guard通过，Edge十组通过（原九组＋G循环／输入／弹窗／非连发／关闭保持／导出不变）。新实图展示后独立原生60秒unanswered，未验收或发布。新脚本首轮快捷键面板选择器错误保留，修正脚本后通过，产品源码未因此变化。详见`ui-audit/2026-10-22/editor-position-grid/G_SHORTCUT.md`，下文3726／九组保留为初版证据。

用户明确参考ppy加网格和开关，确认change实施、不发布。独立`pi/editor-position-grid`基于414fd12，主目录按原内容逐份核对后定向同步9份源码／测试；原引用／索引、其它在途工作、旧预览与草稿保持，不重建主目录dist。

功能菜单提供「位置网格与吸附」「切换网格间距」，默认关／16，4／8／16／32循环。中心原点、白色细线0.1／中心0.2、1CSSpx线宽并加入帧签名。放置ghost与提交同源，物件／多选平移与滑条锚点移动／插入吸附，物件重叠优先；音效专注、撤销与取消保持。设置只本机、不改谱面或云清单；不冒称实现ppy完整三形状／旋转／距离／Shift工具箱。

精确269文件／3726项全量、完整src／tests ESLint及正式build通过，4011静态／4037guard通过；主目录同步后完整269／3726及src／tests ESLint同样通过，未重建主目录dist。真实Edge九组通过：开关不改数据、实际网格／菜单、偏心抓取导出112／288、重叠优先301／251、Esc取消、关闭后自由117／291、放置400／336、间距循环／刷新、390px触屏菜单。各次撤销导出逐字回基线；页面异常／console／站外请求／业务写0。多选与滑条锚点等额外走真实交互层单测，无生产OAuth或云写。后端未改，不重跑workerd。

首轮TS构建问题已修；新工作树CRLF夹具和缺cloud依赖路径造成测试失败，原件字节恢复和既有依赖junction后全量通过。三轮浏览器均九组通过，后两轮仅调整截图等待动画／导入提示，非产品源码修复。实际图已展示，原生120秒超时`unanswered`，不当作Yes。预览http://127.0.0.1:56970/editor，无生产中继。未提交／推送／部署，公众日志218保持。完整证据、ppy依据与差异见`ui-audit/2026-10-22/editor-position-grid/VERIFICATION.md`。

## 2.82 全面审查修复与书签评论选择保持（2026-10-22，已上线）

用户本轮「修复后发布」并再次「发布」授权；其后确认录屏播放卡住由音频驱动丢失导致，明确不管，原审查第6项不实施。其余16项及新增书签胶囊选择保持已上线。胶囊打开后点选／800ms长按／Ctrl多选／持续框选保留，松手可绑定选中；仅正常空白单击关闭，取消／捕获丢失不补点击，X／Esc保持。

独立pi/project-audit-fixes基于Private a9d200c；源2d43011ad17b5470041b6ad8cbd2b83dfb410686同Git对象备份Private，Worker8e1af93e-2f66-460e-9d7c-fc52b3faf5e4于2026-10-21T16:53:20.282Z（北京时间2026-10-22 00:53:20）接管100%。精确268文件／3714项、完整ESLint、前后端类型、203真实隔离workerd、正式build／4011静态／4037guard与dry-run通过。后端恢复所有表同事务、账号身份guard仍在事务内；封面使用预留／不可变候选／旧指针CAS、兼容旧封面路径，有界blob正文及路径规范接通。

3路独立复审首次发现7项未闭合分支，补齐后同一批保留子代理针对性复核均OK；实际桌面与CDP触摸图展示后原生弹窗2026-10-21T16:44:20.6019937Z返回6／Yes。验收入口SHA256为2e2152d9835a62ed06928c01ebf3ffdd92a37a3eaaf1d174cfc5e8cdeb4ed9ce。本机browser04八组与原编辑器九组过；工坊本机前七组过，最后日志旧214数量断言失败保留，修正脚本为218后在生产八组完整通过。

生产88／88只读HTTP与24份JS／CSS哈希首跑通过，真实匿名Edge编辑器9＋工坊8组首跑通过；已部署真实静态包上，API全由本机浏览器拦截模拟的书签／触摸／身份／后台8组首跑通过，三组共25检查。模拟绑定三个物件ID不是生产真实云写。9条既有统计CSP单列，匿名两组有5关联失败；应用异常／普通console／业务写0，客户端模拟组未采requestfailed不称全量资源异常0。没有生产OAuth完成、上传、云保存、删除、备份恢复或手工迁移，普通GET仍可能更新限流／懒建。

日志214→218，旧214逐项不变，新00:20:17为文案记录而非部署时刻。17资源上传、4019复用；无配置、依赖、采样／许可、域名或OAuth修改，*/15 cron、旧域／预览禁用、schema3、工坊GC、地图pin和维护恢复身份保护保持。回退还必须保留新cover-UUID.ext读取／下载兼容，不能直接回滚不识别新封面的旧Worker。

夹具CRLF、旧交互／排程预期、一次后端显式返回类型、浏览器拖框点命中Sonner提示、旧日志数量、导出空字段导致全证据空白检查失败均留档；真实导出原字节不归一化，源码空白检查通过，不称整个任务全首跑。原目录定向同步并保留HEAD／索引／其它工作、草稿与旧预览，不重建主目录dist；新隔离预览http://127.0.0.1:65039/editor。详细修复映射、验证与生产证据见ui-audit/2026-10-21/project-audit-fixes/VERIFICATION.md、RELEASE.md及production-summary.json。

## 2.81 物件轨时间拖动与最近谱面保留发布（2026-10-17，已上线）

用户在两项实现汇报后明确「发布」，本次聊天授权独立记录于release-authorization.json，不改写§2.80原生unanswered。独立pi/timeline-object-time基于Private eaf7212，源35ab70b0c4c38563cfd7d342e4517235e972cc79按同Git对象备份Private；Worker1698cbc6-5547-4ad9-93b0-3de99bf1ea9b于2026-10-17T02:00:42.335Z（北京时间10:00:42）接管100%。

精确265文件／3678项、完整ESLint、前后端类型、正式build／4011静态／4037guard及Worker dry-run通过。后端代码、配置与依赖未改，202workerd沿用上一精确包有效证据，不冒称本轮重跑。实现与本机18组以§2.80有效证据为准，发布包只新增两条公众日志及日志回归。

生产88／88项GET／HEAD首跑通过，24份JS／CSS哈希与正式构建一致，index SHA256为bed0edfcc37b3bebc090ed82b5b437b822f0ac636ccace58a1f365387740d979。真实匿名Edge桌面9组＋CDP触屏9组＋工坊8组首跑通过：单圆／整组细分拖动、1/8毫秒取整、中央物件优先、滑条尾折返、撤销／Esc／失焦／专注、未保存离页返回／刷新仍置脏、同步标记副本保留、手机入口；8857按钮／四类原音与许可WAV／ZIP／混音和214条日志顺序保持。同步标记只在隔离浏览器本机写入，不是生产账号云保存。8条既有统计CSP及8关联失败单列，页面异常／普通console／非统计失败／业务写／阻断外网0。

17资源上传、4019复用；无OAuth完成、上传、云保存、删除或手工迁移，测试图仅隔离浏览器本机副本；普通GET可能更新限流／懒建。旧212条日志逐项保持，两条新增09:55:31为文案记录而非部署时刻。原有schema3、工坊GC、地图pin、维护恢复身份保护、域名／OAuth、*/15 cron及旧域／版本预览禁用均保持。主目录仅同步日志配套和交接，旧引用／索引与其它工作／旧预览／草稿不动，不重建主目录dist。详见`ui-audit/2026-10-17/timeline-object-time/RELEASE.md`。

## 2.80 物件轨时间拖动与最近谱面保留（历史本机验证，后随§2.81发布）

独立pi/timeline-object-time基于Private eaf7212。用户新增物件轨拖动改时间，并补充离页返回保留最后查看的图；未授权本轮发布。时间拖动仅物件模式，当前细分吸附、抓取偏移、多选整组、转盘头尾同移、滑条尾折返优先，一次模型通知／一次撤销。共享预览同步time索引／排序／终点、按预览时间判可见及保留combo；取消、失焦、捕获丢失、输入／模式／工具／模型／选择变化不提交。

最后打开的本机记录、资产和快照保留（含云同步副本），站内「仅保留本机」缓存成功再离页、返回／刷新仍恢复未保存修改并置脏，不推进保存点／不上云。其它已同步旧缓存回收，未同步草稿不删除；替换收到地图／公开讨论图的放弃路径保持。可选本机unsavedChanges不升级DB或云清单。

精确265文件／3677项与完整ESLint、正式前端类型／build、4011静态／4037guard通过；同步主目录后同265／3677和完整ESLint通过，不重建旧预览dist。新增红阶段8项失败。最终run04桌面9组＋touch02真实CDP触屏9组全过：真实单条／多选125ms、1/8格4563ms、中央物件优先、滑条尾折返、Esc／失焦／专注、单步撤销、未编辑离页、未保存暂存返回／刷新、已同步副本与390px入口。触屏为浏览器coarse／hasTouch＋touchStart／Move／End，不冒充实体手机；生产未访问，页面异常／console／业务写／站外0。index SHA256：9113792c6f94eda90a9abeb4e6a1f84d5390e297fa110e65898525ee5e32c19c。

run02脚本忽略旧多选导致中心单选误断言失败，补真实取消旧选择后通过；最终等待入场动画后重新展示对话框，预览时间索引／combo配套修订后同包18组及完整测试再过。实图已展示，原生120秒未答复，acceptance.json记unanswered，不宣称已验收。独立http://127.0.0.1:65082/editor可试，旧引用／索引／预览／草稿保持。未提交、推送或发布；现役4ab51e06与212条公众日志不变。完整证据见`ui-audit/2026-10-17/timeline-object-time/VERIFICATION.md`。

## 2.79 编辑器四项合并发布（2026-10-17，已上线）

用户清单后明确「全部发布」，范围为重叠吸附、无需Shift的Ctrl＋逗号／句号90°旋转、胶囊避让／删除顶部灰层和拖动物件时跟随。独立Private abeea28基线；发布源c1078c340ac1e0bfea214b8c99459fbe9eda2789同对象备份Private，Worker4ab51e06-7d22-4475-ab7a-e7db6a598b1b于2026-10-16T17:45:50.046Z（北京时间10月17日01:45:50）接管100%。

精确264／3657、完整src/tests ESLint、前后端类型、202／202真实workerd、正式build／4011静态／4037guard及dry-run通过。同一最终构建真实Edge27组通过：跟随5、吸附8、旋转7、避让7，含实际导出／单步撤销、取消、手机与原生全屏。生产88／88项HTTP、24份JS/CSS哈希一致；编辑器20组首跑通过，工坊8组通过（首轮7组通过后日志断言因沿用209失败，修正脚本为212后8组通过）。最终有效四份浏览器结果共5条既有统计CSP及5关联失败；页面异常／普通console／非统计失败／业务写0。未完成OAuth、上传、云保存或迁移，测试包仅匿名浏览器本机导入，不上云；普通GET可能更新限流／懒建状态。

首次预览8861被旧服务占用，第一组读到旧包失败，随后独立随机端口27组通过；新增日志后旧「吸附未发布」测试一项失败，按本轮已授权发布更新为新旧历史分开断言后全量通过。首次提交未产生：显式添加已忽略父目录的数据文件返回非零，其后整棵空白检查拒绝真实导出.osu的空字段尾空格；保留证据字节，仅对自编源码／文档检查后成功提交。所有失败留档，不宣称全首跑。

公众日志209→212，旧209内容与顺序完全保持；01:39:41为文案记录而非部署时间。index SHA256为4adfc27e10e08cbdd0692be4d814c75284ade08c12b129b8ac00fb3961d8936b。cloud／public／scripts／工坊实现／配置无改动，保留8857与四类采样、schema3、GC、地图pin及维护恢复身份保护。主目录引用／索引、其他在途工作和旧预览／草稿不动。详见`ui-audit/2026-10-17/editor-pending-release/RELEASE.md`。

## 1. 当前门槛与规模

| 门槛 | 命令 | 状态 |
| --- | --- | --- |
| 单元／集成测试 | `npx vitest run` | **修复分支 `pi/audit-fixes` 274文件／3761项通过**；最新精确发布包269／3729（§2.84），不混为同一包 |
| 静态检查 | `npm run lint`（`eslint src tests scripts`） | 全部前端、测试与脚本零错误、零警告；cloud 历史告警不在该门槛内 |
| 生产构建 | `npm run build`（tsc -b + vite build） | 通过 |
| 后端类型 | `cd cloud && npm run typecheck` | 本轮精确发布包通过（§2.78） |
| 后端smoke | `cd cloud && npm run smoke` | **202／202真实workerd本轮重跑通过**（§2.78）；§2.65云保存11项为历史专项，不称本轮重跑 |
| 真实解码预算探针 | `cd cloud && node scripts/test-archive-budgets.mjs` | **28／28全部通过**（2026-10-10历史验证，本轮未重跑） |
| 依赖漏洞 | `npm audit --package-lock-only`（根目录与 `cloud/`） | 本会话只读审查阶段均为0；本轮依赖未改，沿用该证据 |

首页重组、链接调取及抽屉视觉修订已获用户截图验收与明确发布授权，当时生产为代码 `9b1a275`、Worker `9f33ee3f-fb1b-43e2-a8fe-52f6b01eb80e`，生产证据见§2.10。推荐入口仅本人主页的 `989bd7b` 已于2026-10-11验收发布，见§2.14；随后设备适配 `77d0067` 已获截图验收与发布授权，生产 Worker 为 `a549bb2d-ee02-4371-97ab-611d22681a4c`，见§2.16。之前进度检查见§2.12；各节发布版本、测试规模及证据均保留为对应阶段的历史记录。

后续用户明确要求电脑端前端逻辑保持适配前原样，本机证据见§2.17。修正版 `40206b8` 已获用户截图验收与明确发布授权，并于2026-10-11北京时间15:15:43发布，当时生产 Worker `71c33b16-6595-46a6-aeaa-e070eb0846e0`，100%流量，真实生产核验见§2.18。此前2026-10-12 `hitsoundbox.com` 域名绑定及旧域登录兼容：实现 `2b139c3`、Worker `b2b64d6a-b8da-4d0d-8508-44a1131a0e01`，北京时间23:25:14上线、100%流量，真实新域登录完成，见§2.32；此前折返滑条尾圈修复见§2.31、地图发送见§2.30，隔离再次自检补漏见§2.29。

历史生产（2026-10-15，外缘接触框选）：实现／发布源 `34aa1a0`，Worker `3631e4a7-cd96-4856-a678-65e35bc9348e` 于 `2026-10-15T12:25:10.556101Z`（北京时间20:25:10）接管100%；精确包3437项、53项生产只读HTTP／17资源哈希、匿名Edge六组及日志页196条检查通过，见§2.61。前一中点源dca7eee／a88f1e80见§2.60，现已被更正。后端未改，202项workerd沿用§2.58，不称本轮重跑；上一公众日志页a896713／205699d9见§2.58。上一可靠性优化43d15ef／ee81bb84证据见§2.57。上一四角选区版见§2.51，其它未发布在途功能不混入。此前时间轴拖尾手势修订见§2.50，滑条拖尾首轮与选中优先见§2.49，实时预览与New Combo见§2.48，其余发布保留各节历史记录。

工作约定（AGENTS.md）：任何代码改动后必须三门槛（vitest / eslint / build）全绿
才允许提交；每阶段一次 git 提交，提交信息中文。

## 2. 验证方式

- **单元/集成**：vitest。编辑器内核（`src/editor/`，零 React 依赖可直测）在
  `tests/editor/`；站点与后端在 `tests/`。含 41 张 .osu fixture 的无损
  round-trip（解析→导出→重导逐项等价）、.osz 进出 fixture、
  `perfMarathon.test.ts` 6503 物件马拉松图性能基准（解析/构建/派生重算/事件表）。
- **浏览器实测**：`npm run dev`（vite:3000 + 云端 Worker 的 wrangler dev:8787，默认开模拟登录
  `/api/auth/mock?...`；`npm run dev:seed` 灌本地音效并重建索引）+ 浏览器自动化。真实谱面 `public/tmp-phase9/MIMI - Slowly Night.osz`
  （其余 dev 测试包已清）验证导入、双模式渲染、播放/seek/变速、音效试听与编辑。
  该谱面与 `public/*-probe.html` 诊断页只在 dev server 可用——生产构建由
  `excludeDevOnlyAssets`（`scripts/devOnlyAssets.ts`）从 dist/ 删除（2026-10-08）。
- **样式迁移核对（2026-10-08 Tailwind 3→4）**：迁移前在本地开发环境对 24 个页面状态逐元素抓 70 项计算样式
  （颜色经 canvas 归一为 sRGB 字节）存 IndexedDB，迁移后逐项比对；等价写法（`calc(infinity*1px)` 圆角、透明零尺寸
  阴影层、translate 属性与 transform 矩阵、space-y 上下边距互换、渐变 `in srgb` 与显式色标位置）归一后，除有意删除的
  两个从未显示的光斑外全部一致。另比对新旧产物 CSS 的类名全集，v4 新生效的类逐个审过。注意：浏览器面板隐藏时
  CSS 过渡不推进，取样前要 `document.getAnimations().forEach(a => a.finish())`。
- **vite HMR 注意**：canvas 类实例（PlayfieldCanvas 等）持有的函数引用可能不因
  HMR 更新——实测渲染类改动前先**整页刷新**再验证，避免误判。

### 2.1 用户目录扁平化（2026-10-10）

首页与编辑器统一为「官方始终第一 → 用户 → 分类」，去掉社区总层及上传库名层。同用户多库合并分类，但保留各条目的库 ID、来源 URL 与独立播放身份。根文件经「未分类」选择，父分类中的直接文件经「本目录」选择，不混入子目录文件。

回归覆盖 `tests/userLibraryTree.test.ts`、`tests/categoryTree.test.ts`、`tests/soundList.test.ts`、`tests/editor/soundLibraryPanel.test.ts`：多库合并、不同用户隔离、同路径音效来源、无 osu ID 用户、未分类、本目录计数与选择、已展开用户新增库自动加载及在途请求去重、加载错误及过时请求、可见库消失与移动抽屉切换。本轮完整 vitest、build、编辑器及所改前端 eslint 通过，后端代码未改。

本地浏览器：首页与编辑器实际显示官方第一、Lasse 下直接显示两类目录；「本目录」正常列出 starter pack 的 16 条直接音效；首页「未分类」列出 1 条本地根文件，下载仍指向原库 ID 1。生产只有 2442 条、本地 2448 条的差异保留，未删改音频数据。

**生产验证完成**：2026-10-10 发布代码提交 `e348bdd`，Worker 版本 `7ceb08d1-da35-4fec-928f-2b9ceee6c49b`，主资源 `index-D8hW61DE.js`。curl 健康接口为 200 / `{ok:true}`，库列表仍为官方 45 条 / `is_system=1`、Lasse 2442 条 / `is_system=0`。首页与 `/editor` 均在真实浏览器中展开验证：官方置顶，Lasse 顶层下直接显示 `hitsounding_starter_pack`（21）与 `hitsounds_lasse_jan2021`（2421），无「Lasse 音效库」父文件夹或社区总层。编辑器结果截图已保存。

### 2.2 分片上传与评论删除安全修复（2026-10-10）

用户提供的 DeepSec 已完成本地扫描与误报复核；补充业务审查确认的两项缺口在隔离环境修复。新增 `tests/cloud/commentDeleteSecurity.test.ts`（21项）、`multipartRateLimit.test.ts`（4项）、`multipartUploadSessions.test.ts` 与 `multipartScanCleanup.test.ts`（合计32项）。测试执行真实 SQLite SQL，注入 R2／D1 故障并检查实体及账本的清理效果。

覆盖原子并发预留、三任务上限、跨账号拒绝、固定片长与总量、成功片幂等重试、完整 ETag 清单、part／complete／abort 互斥、过期回收、清理故障保留预算、慢扫描和令牌失效、清单失败回滚、恢复用户后保留账本、幂等迁移及索引查询计划。评论回归覆盖作者、管理员、超管及配置名单管理员的 normal／warning／suspended／banned 状态，拒绝时数据库原评论保留。

新增真实 Worker smoke 通过：超量分片写前413，并发预留只准一份，活动预留影响普通扫描，跨账号part／complete／abort全部404，末片及伪造清单拒绝，R2过期上传确实中止，11.5MB两片ZIP用反序清单提交仍能正常扫描且释放原包预留；暂停／封禁管理员删他人评论403，正常管理员可删。逐片限流独立计数，超额429及Retry-After，账号和匿名IP隔离。

旧实现真实 smoke 红灯为163通过／1失败（声明100字节却接收超过1MB分片）；评论回归红灯8项。发布前最终全量140文件／2015项、171/171 smoke、build、编辑器及新增测试eslint、cloud typecheck均通过。扫描后的解压暂存维持原有一小时清理规则。

**安全修复已上线**：2026-10-10 经用户明确授权发布代码 `14271bc`，Worker 版本 `4b2fe150-f4d6-4eff-bc50-f8dff65cdd7c`；回滚前版本为 `7ceb08d1-da35-4fec-928f-2b9ceee6c49b`。本次版本仅后端安全改动，前端资源仍为 `index-D8hW61DE.js`。正常请求首次创建 multipart v2 账本表，未执行生产写入漏洞探测；上线前没有账本记录的旧分片任务需重新上传。

发布前后只读 HTTP 证据见 `security-audit/2026-10-10/production-security-release-checks.json`，脚本为同目录 `check-security-release-http.mjs`。`/api/health`、`/api/libraries`、`/api/settings`、`/`、`/static`、`/editor`、`/admin/users` 共7个GET均200；官方库ID2／45条／`is_system=1`、Lasse库ID1／2442条／`is_system=0`和公开设置不变。四个SPA入口HTML哈希及CSP与基线一致，实际引用的index／react／wavesurfer三个JS资源HEAD均200 `text/javascript`。普通音频 `/community/1/hitsounding_starter_pack/all%20purpose%20clap.wav` HEAD为200 `audio/wav`／83719字节，官方 `/samples/official/v2/normal/hitnormal.wav` HEAD为200 `audio/wav`（静态HEAD未给Content-Length）；均带 `nosniff`。脚本不带cookie或鉴权token，报告只保存白名单响应头、公开数据、路径及哈希，无秘密原文；Worker版本字段由部署方提供，HTTP本身不返回版本ID。

**本次浏览器验证完成**：新IAB临时标签页已实际渲染 `/editor` 与首页，并分别展开Lasse，官方45置顶、Lasse2442下直接两类目录21／2421。首页截图保存为 `security-audit/2026-10-10/production-security-release-home.jpg`；首页DOM与控制台记录为同目录 `production-security-release-browser.json`，未发现警告或错误。未使用生产上传／删评论来验证漏洞，安全行为已由上述隔离测试覆盖。

**当前流量确认**：再次运行 `wrangler deployments list`，最新发布于 `2026-10-10T04:12:57.437Z`（北京时间12:12:57），版本 `4b2fe150-f4d6-4eff-bc50-f8dff65cdd7c` 承接100%流量，发布消息为「安全修复14271bc：分片上传资源控制与评论删除状态门禁」。保留前版作为回滚参照，未执行回滚。

### 2.3 数量显示与服务器额度检查（2026-10-10）

按用户要求移除全站顶部「已索引 N 个音效」及首页／编辑器音效库树中官方、用户、文件夹右侧的数量徽记。底层文件数、搜索结果统计、列表条数、目录展开／选择和「本目录」保留；已有分类树与编辑器面板测试同步调整，没有新增测试项。

本次全量 `npx vitest run` 为140文件／2015项通过，`npm run build`、`npx eslint src/editor tests/editor` 及受影响站点组件／页面／测试均通过。构建主资源 `index-DIhH9fpw.js`、编辑器资源 `EditorView-Bc55elIX.js`。未修改后端；171/171 smoke及cloud typecheck为§2.2安全发布时的通过记录，本次未重复运行。

额度只读报告与生产D1查询快照在 `quota-audit/2026-10-10/`。快照只取一天窗口的25个查询组，合计40610读行不能代表全天或全账号总用量。完整库详情14次共34202行，单次文件搜索2500行；同库引用的在途重复详情、波形预取、HEAD进入下载／备份生成流程等结论来自代码复核，未对生产做负载或写入探测。隐藏徽记不降低这些查询；审计中的优化建议尚未实施。

**界面更新已上线**：发布代码 `592e043`，Worker版本 `9ce9466f-c0dd-4645-aa6e-c3d8bf38746a`，回滚参照为原安全版本 `4b2fe150-f4d6-4eff-bc50-f8dff65cdd7c`。生产健康接口、首页和编辑器三个GET为200，引用新主资源；三个静态JS资源HEAD为200 `text/javascript`。检查脚本及公开字段证据见 `check-production-ui.mjs`／`production-ui-http.json`，未请求下载或备份HEAD接口。

真实浏览器实际渲染首页及编辑器，两处均展开官方与Lasse分类：官方、用户和子目录无数量徽记，首页顶部无「已索引」，官方仍第一。首页截图为 `quota-audit/2026-10-10/production-ui-home.jpg`；DOM和控制台记录为 `production-ui-browser.json`，两页均无警告或错误。只验证空工程与目录显示，未改动用户工程数据。

发布列表只读确认：`2026-10-10T06:10:49.281Z`（北京时间14:10:49）发布版本 `9ce9466f-c0dd-4645-aa6e-c3d8bf38746a` 承接100%流量，消息「移除音效数量徽记592e043：顶部索引与目录数字」。首次列表查询临时网络失败，重试成功；生产页面验证未受影响。

### 2.4 服务器资源优化（2026-10-10，已授权上线）

按用户建议优化后，分为后端及后台维护 `8bc765d`、前端请求／音频 `3d9e7f7` 两阶段提交。最终149文件／2086项vitest、176/176真实Worker smoke、build、编辑器及受影响前端／新增测试eslint、cloud typecheck均全绿；新增受控文件的仓库卫生检查通过。较早全量中唯一旧断言误把不同DB绑定当作同一初始化缓存，改为验证同绑定只初始化一次；后续全量全绿。

新增回归覆盖：同库详情在途合并、强刷旧响应、失败重试、换号及角色／状态隔离、晚到登录后树预热；缓存峰值仅读、首次显式试听才下载、过时播放不出声／计数、归一化及连续播放；搜索文件scope、取消、权限／过滤条件隔离、完成或失败释放、独立读取桶及拒绝后不写计数；下载HEAD／304／416不计数、元信息不重复、ZIP登记清单、容量限制、完整性、背压、取消及R2失败停止；维护28项覆盖存储短缓存、备份方法／鉴权／并发、清理3页上限／过期／故障／账本保护，以及用量本地barrier、跨实例CAS、写后失效、全局恢复、v1及迁移先后幂等、schema版本竞态。

新增5条真实路由smoke，验证文件scope与搜索HEAD、账号／IP及读写桶隔离、ZIP HEAD与GET限流／统计、单文件HEAD无统计、备份GET／HEAD不创建与POST跨站拒绝；既有配额、上传、版本、恢复、私有／下架／审核门禁全部保留。完整报告见 `quota-audit/2026-10-10/QUOTA_REPORT.md`。

初次自动审批因本版本缺少明确上线授权而拒绝后，用户回复「现在发布」，获准发布版本 `93035434-7d12-4164-8387-517fd45e3f91`。Wrangler部署列表确认 `2026-10-10T06:56:26.499Z`（北京时间14:56:26）发布并承接100%流量，消息「额度优化3d9e7f7：请求合并、按需音频、读取保护与有界维护」。主资源 `index--YssJj_3.js`、编辑器 `EditorView-C2inBAAt.js`；回滚参照 `9ce9466f-c0dd-4645-aa6e-c3d8bf38746a`，未执行回滚。

只读HTTP脚本 `quota-audit/2026-10-10/check-optimization-release.mjs` 检查健康、公开库列表、首页及编辑器4个GET，新主资源与本地构建相同；搜索、整库ZIP及单文件3个HEAD全部200且无正文；实际引用的三个JS资源HEAD全部200。官方ID2／45、Lasse ID1／2442保持。最初脚本漏写ZIP路由后缀`.zip`导致501，修正真实路由后完整重验通过，初次及最终证据分别保存为 `production-optimization-http-initial.json`／`production-optimization-http.json`。

真实浏览器首页及编辑器均渲染通过并展开官方／Lasse分类；首页starter pack「本目录」正常显示16条音效卡片及原库下载地址。数字徽记仍移除，官方仍置顶；无峰值缓存时卡片波形待首次试听生成。两页均无控制台警告或错误，截图 `production-optimization-home.jpg`／`production-optimization-editor.jpg` 与DOM／日志 `production-optimization-browser.json` 均已保存。未播放、上传、生成ZIP或备份、修改用户工程，也未执行生产负载测试。用量v2首次相关请求幂等自建，其迁移兼容由隔离测试验证。

ZIP成品缓存未引入；清理仍由请求触发，游标位于单实例，不能把隔离测试通过当作生产账单降幅或每日额度保证。

### 2.5 Hitsound 下拉标签简化（2026-10-10）

按用户要求，SampleSet 与 Additions 下拉标签只显示名称，移除括号说明和两处快捷键文案。下拉选项、继承、选中／聚焦编辑与实际快捷键操作不变。两项原文案测试先在旧实现失败，再于新实现通过；最终149文件／2086项vitest、build、编辑器eslint全绿。生产构建本地浏览器已实际渲染，名称与选项正确，控制台无警告或错误。后端未改，沿用上一版176/176 smoke与typecheck结果。

用户明确回复「现在发布」后，提交 `cb1cb79` 已于北京时间2026-10-10 15:22:24上线，Worker版本 `e8f33f4f-48b3-49d4-88e5-b5b9dbfa1f94` 承接100%流量；回滚参照 `93035434-7d12-4164-8387-517fd45e3f91`。只读HTTP确认健康 `{ok:true}`，线上入口引用 `index-BCxaDZe2.js` 与本地构建一致，编辑器资源 `EditorView--vAVWlDp.js` 为200 `text/javascript`。线上浏览器实际渲染两个简洁标签及原下拉选项，控制台无警告或错误；未导入或修改用户工程。

### 2.6 状态提示、统一帮助与编辑器首次引导（2026-10-10，已验收上线）

按用户逐功能选定方案实现：状态提示使用实心深色底与状态彩色边框，编辑器位置为选择按钮右侧、时间轴下方。原透明根因是把裸 HSL 通道变量直接作为完整颜色传入 Sonner。App 保留一个常驻提示容器，编辑器只发布坐标，避免懒加载期间漏掉登录错误等提示；尺寸观察加布局量位，支持侧栏与时间轴调整。长提示限制剩余视口高度，关闭按钮位于卡片内。

只移除编辑器浮动问号，保留「帮助」菜单。首页、社区及编辑器共用原编辑器式深色帮助外壳，包括目录、分节双列表、过渡动画和焦点约束。编辑器「重看引导」仅在帮助窗口底部，未增加菜单项。帮助关闭后旧捕获监听立即失效，防止新引导获得焦点时被旧窗口抢回。

编辑器首次进入增加六步高亮引导（导入、时间轴、选择、音效库、音效与样本、保存导出），允许跳过。匿名 guest 和登录账号分别按 v3／editor 保存完成标记，已有首页／社区／个人页标记不重置；等待懒加载编辑器挂载后启动，切页卸载取消延迟回调。引导及其关闭动画隔离编辑器快捷键与滚轮，并支持 Tab 循环、焦点恢复、全屏与视口重定位。首页引导目录说明同步为官方置顶、用户下直接分类。

最终全量154文件／2109项vitest、build、编辑器及受影响前端／测试eslint、diff检查全部通过。新增回归涵盖完整颜色与选项合并、提示位置钳制、共享帮助焦点／目录／重看切换、身份隔离、编辑器就绪、页切换与捕获输入。后端未改，176/176 smoke与cloud typecheck沿用§2.4前一版本基线，本轮未重跑。间距修订前构建主资源 `index-CyQ0uD5v.js`、编辑器 `EditorView-Bm0odTeL.js`，最终发布资源见下文。

发布前本地dev浏览器逐步走通六步、跳过与完成后刷新不再弹出、帮助重看重新启动并保持焦点在引导内。随后用构建产物的独立预览 `http://127.0.0.1:4173` 重验编辑器首次进入、重看入口和提示，以及首页／社区帮助；实际渲染正常，构建版控制台无警告或错误。截图 `editor-status.jpg`、`editor-help.jpg`、`editor-guide.jpg`、`home-help.jpg`、`community-help.jpg` 与公开DOM量位／日志 `browser-checks.json` 在 `ui-audit/2026-10-10/help-onboarding/`。提示实测背景rgb(20,20,28)、文字rgb(244,244,245)、成功边框rgb(52,211,153)，位于选择按钮右侧、时间轴下方；首页／社区问号保留。未导入或修改已有工程。

**截图验收后的间距修订**：用户反馈提示贴近节奏细分轨道，再经三方案弹窗选择24px留白。仅把编辑器提示锚点由top-2（8px）改为top-6（24px），横向位置与其他已确认功能保留。154文件／2109项vitest、build、编辑器eslint再次全绿；最终主资源 `index-L_ntfn6c.js`、编辑器 `EditorView-DOvW53Ha.js`。发布前构建版实际量位为时间轴整行底部173px、提示锚点197px，空隙准确24px；画布内部底部为172px，其外另有1px边框。截图 `editor-status-gap24.jpg` 与 `gap24-browser-checks.json` 保存在同一证据目录，构建版控制台无警告或错误。

**当前生产已发布**：用户对修订截图明确回复「符合要求，发布到线上」后，代码 `f031392`、Worker版本 `9caf911b-8281-43ef-bdc3-4904c5bd0c44` 于 `2026-10-10T08:13:17.462Z`（北京时间16:13:17）发布，承接100%流量；回滚参照为前版 `e8f33f4f-48b3-49d4-88e5-b5b9dbfa1f94`，未执行回滚。线上主资源与最终构建一致，为 `index-L_ntfn6c.js`、编辑器 `EditorView-DOvW53Ha.js`。

**生产只读HTTP 7/7通过**：`/api/health`、`/`、`/community`、`/editor` 四个GET均200，健康返回`{ok:true}`，三个页面引用最终主资源；主JS、编辑器JS与CSS三个HEAD均200且MIME正确。证据为 `ui-audit/2026-10-10/help-onboarding/production-http.json`。首次传输尝试因本地代理连接失败未收到HTTP响应，重试后完整通过；该连接失败不代表生产HTTP失败。检查不带cookie或鉴权token，不写生产数据，不生成下载或备份；Worker版本来自部署记录，HTTP本身不返回版本ID。

**生产浏览器核验通过**：真实生产编辑器首次六步引导已显示，跳过正常；「帮助 → 使用帮助」打开深色窗口，实测背景rgb(20,20,28)、边框rgb(46,46,58)，底部「重看引导」重新打开第1/6步，帮助窗口关闭。生产提示锚点top197px，时间轴整行底部173px，准确24px；左坐标314px位于选择工具栏右边界306px的右侧，发布的CSS坐标与锚点一致。编辑器无浮动问号，控制台无警告或错误。截图 `production-editor-guide.jpg`、`production-editor-help.jpg` 与 `production-browser.json` 保存在同一证据目录。核验使用匿名空工程，未导入或修改用户工程；生产未重新触发4秒状态提示，实心彩框由已验收构建截图与部署资源一致性确认，生产位置由DOM实测确认。账号隔离与六步完整流程沿用发布前构建版验收。

### 2.7 两阶段安全修复与候审管理交付（2026-10-10，已验收上线）

用户分页选定的8组选项覆盖本轮10项发现，全部按已选方案完成。两阶段提交为 `f758bc4`、`aeccab7`；用户对实际截图明确回复「符合要求，发布到线上（推荐）」后已发布，§2.6为旧版历史证据。

第一阶段 `f758bc4`（限制归档解压资源并外置中继运行凭据）的独立暂存快照通过156文件／2119项vitest、176／176后端smoke、build、编辑器eslint和cloud typecheck。快照使用Git原始文件字节，避免Windows自动换行改变谱面无损回归夹具；完整第二阶段的最终门槛见下文。

| 已选方案 | 最终行为与验证范围 |
| --- | --- |
| 保留格式、受限解压 | ZIP在解码过程中执行单文件100MiB／总1GB／5000项预算；非ZIP输入及解码容器限32MiB，7z先检查清单再有限提取。28／28真实解码预算探针验证实际解码器及预算出口；大容器提示转ZIP。 |
| 账号扫描暂存账本 | 原包、解压文件、UTF-8元数据和转正式复制绑定账号并原子预留真实用量；消费后转持久实占，取消／过期只有R2确认删除后释放，清理失败保留账本。上传关闭／换包主动取消扫描任务，成功消费后不再取消。 |
| 编辑器blob原子预留 | 按账号／哈希原子预留，正式与进行中上传统一计入1GiB预算；唯一写入对象、账号锁和引用／删除门禁保护并发保存，确认R2删除后才释放残留预算。 |
| 待审版本隔离 | 新上传和恢复写入 `community/<id>/revisions/<UUID>/` 不可变目录；候审清单独立，旧批准版本和公开版本号保持可读。审批绑定UUID，以D1 CAS原子切换指针、文件索引和版本记录；驳回／取消仅绑定对应候审提交，公开通知在批准后发送。 |
| 删除旧会话兼容 | 仅对cookie原文计算SHA-256并查询／登出，不再接受遗留明文或数据库摘要重放；旧明文需重新登录，新摘要会话保持有效。 |
| 试听板白名单与字节预算 | 仅保留 `source`／`path`／`url`，自动剔除未知字段，入库再次归一化；键名64字符、值500字符、mapping UTF-8序列化64KiB、完整请求128KiB封顶。 |
| hidden与官方权限统一 | popular／trending、关注及搜索用户公开库数量统一排除hidden；官方库上下架和举报隐藏服务端要求superadmin。 |
| 中继配置迁出项目 | 真实配置移到 `C:/Users/<user>/AppData/Local/osu-sound-library/relay/relay.env`，项目内旧文件删除；内容一致性已核对，不记录哈希和值，ACL仅当前用户和SYSTEM、无继承。未旋转密钥、未重启真实中继。 |

后台普通库文件删除／替换补齐COW：先按库主真实配额预留，复制完整当前目录并生成audio／tree索引，再以header nonce、租约、当前指针／版本／审核状态和完整文件清单执行CAS。`maintenance`转 `managed`与公开切换在同一事务；过期回收先抢赢时迟到写入不能发布。批准历史对象和旧Lasse `sounds/` 原件保持完整；失去公开及批准历史引用的旧管理副本转为 `failed`，清理失败保留所属账本，由定时任务续收。初审通过会将当前管理副本关联为批准历史，历史下载／恢复仍取得审核时的原始字节。

回归先在旧实现验证失败，再实施修复。定向测试使用真实内存SQLite／D1事务语义及行为R2夹具，覆盖摘要重放与新会话兼容、额外字段剔除和真实UTF-8预算、扫描账号隔离／并发预留／消费与失败清理、编辑器并发超额与引用／删除竞态、候审权限／审核CAS／历史恢复、管理COW／事务回滚／过期回收抢占／迟到写入及旧副本回收。前端回归覆盖指定UUID预览／取消／审批、待审版本按钮与提示、上传扫描租约关闭／换包／成功消费生命周期。

**最终完整门槛**：168文件／2218项vitest、186／186真实workerd smoke、28／28真实解码预算探针、build、编辑器及受影响前端eslint、cloud typecheck全部通过。smoke新增真实HTTP行为覆盖候审元数据／文件／单文件下载／版本列表／恢复、旧公开内容继续读取、审批／通知、并发配额、官方超管与公开hidden规则、管理维护历史不变；探针通过不代表Worker全局RSS／CPU有统一硬上限，各组件预算仅约束相应输入、输出和提取过程。

**实际本地浏览器核验**：旧公开1.0继续读取；1.1显示为候审且旧版持续公开，版本窗口提供库主自查预览和取消入口。库主／管理员实际可打开指定提交的文件预览，试听和下载候审音频；管理审核队列区分当前版与候审版，预览后审批绑定具体UUID。匿名候审元数据和音频请求均404。实际页面与修订后的深色按钮已核验，截图随交付展示；本轮没有新增browser JSON文件。DOM结果和匿名探针记录保留在主代理工具输出及仓库外的插件管理补充报告，未复制外置报告进项目。

**运行与迁移边界**：`0009_scan_upload_sessions.sql`和 `0010_editor_blob_reservations.sql`仅创建表／索引；`0011_library_revisions.sql`也是纯创建，所需列由 `ensureRevisionSchema`运行时安全幂等补齐，生产不要直接重复执行ALTER。15分钟cron有界回收扫描、分片、编辑器残留和失败版本／维护写入。本轮未用真实凭据访问线上；真实中继8788端口未监听，没有真实OAuth端到端验证，不能将配置迁移或本地模拟登录作为真实登录成功证据。

取消候审仅限库主／超级管理员，管理员驳回可保留独立候审历史。取消任务标记为可重试回收，文件删除故障或本轮清理预算未完成时保留实际计费，后续定时任务确认对象已空后释放；不修改当前批准指针或批准历史。

新增17项取消回归覆盖删除故障、清理预算、批准状态变化、严格UUID、权限、重复409与D1第二条故障整批回滚；186项smoke含真实DELETE取消端点。最终构建主资源 `index-DYGJE8Rm.js`、编辑器 `EditorView-n_glOYej.js`、候审预览 `RevisionPreview-m-uF42SH.js`。

**生产发布与HTTP核验**：代码 `aeccab7`、Worker `d494f4b8-0e93-47b0-9db3-f3373f7da0c8` 于 `2026-10-10T11:47:20.713Z`（北京时间19:47:20）上线，Wrangler部署列表确认承接100%流量，发布消息「安全修复aeccab7：受限解压、原子配额、待审隔离与定时回收」。生产打包预检与部署均成功，cron为 `*/15 * * * *`。未执行远端迁移或手工ALTER；正常API请求已幂等初始化版本schema，扫描／编辑器账本按首次使用或cron初始化。

发布前9个公开GET与资源／音频HEAD正常；发布后12个GET、6个HEAD共18项均符合预期。健康、公开库／设置／热门／版本列表、首页／社区／编辑器／后台入口均200；模拟登录和两个匿名候审读取均404。线上入口引用新主资源，主JS／编辑器JS／候审JS／CSS的HEAD为200且MIME正确，CSP及nosniff保留。官方库45条、Lasse2442条及两库1.0版本不变，普通音频ETag和83719字节、官方音频ETag均与发布前一致；未执行生产上传、审批、取消或漏洞写入探测，没有真实OAuth端到端验证。只读公开字段证据由Codex Security插件保存在仓库外。

**生产浏览器核验**：匿名临时标签页实际渲染首页，官方置顶、Lasse下直接为 `hitsounding_starter_pack`／`hitsounds_lasse_jan2021`，无冗余父层；切入 `/editor` 后实际渲染空工程、音效面板和首次引导1/6。控制台无警告／错误。工具连接曾断连和超时，恢复后已完成真实页面读取及截图；未将工具故障记作站点HTTP故障。实际截图在任务仓库外visualizations目录并随交付展示。部署后的交接记录更新再次通过168文件／2218项vitest、build、编辑器eslint，构建资源指纹与线上相同。

**回滚边界**：前版 `9caf911b-8281-43ef-bdc3-4904c5bd0c44`／代码 `f031392` 仅是新存储写入前的有限参照，未执行回滚。新版本批准／后台COW切换 `active_prefix` 或新编辑器资产写入后，旧代码不识别新路径，且旧版本恢复可能误删 `revisions/`；应保留新schema和存储读取规则做前向修复，不能直接全面回滚旧Worker。

### 2.8 首页重组与谱面链接调取（2026-10-10，本地验收）

按用户六页选定方案完成：社区页面及专属热门／趋势榜、精选退役，推荐谱面移至首页下方；上方音效库大卡片内左侧目录、右侧试听与下载。首页音效波形、时长展示／筛选与自动连播删除，A/B仅保留显式手动试听（A/B 对比已于 10-10 整体删除，见§2.11）。官方置顶、用户分类、音效身份、普通库数据与权限、个人主页、旧新音频流继续兼容。第一阶段 `2d799b1`；旧 `/community` 页面地址归首页，OAuth回原页白名单同步更新，退休API返回404，不清除历史库数据。

推荐卡片右侧抽屉提供下载无视频包与编辑器打开，悬停／键盘聚焦过渡展开、触屏常驻；网格预留抽屉空间。编辑器常驻链接框自动调取，显示实际下载进度、绿色就绪、加载／删除和本机20条去重历史。临时包仅在当前页面内存持有，换链接、取消下载或真正离开页面清理；成功加载释放原包并保存本机谱面及资产，不触发云端保存。多难度取消保留已下载包，可重试加载。

（2026-10-11 起改为 Sayo 全部下载节点 + osu.direct 备用，见§2.11）当时唯一镜像为Sayo，浏览器直连，无本站下载中转。谱面包128MiB／90秒，难度元数据1MiB／15秒，实际流大小与ZIP结构校验；只允许精确下载主机及对应无视频路径，不对任意用户URL发请求。CSP只增加 `https://api.sayobot.cn`、`https://txy1.sayobot.cn`、`https://cmcc.sayobot.cn:25225` 三个连接源，Worker与静态 `_headers` 共用来源。镜像返回其他来源会报错，不自动切换来源。真实端点证据见 `ui-audit/2026-10-10/home-restructure/download-source-verification.json`：39804无视频包6,950,251字节、8个条目、5个.osu、0个视频，未把远端谱面音频纳入仓库。

回归包括：来源／大小／超时／取消与ZIP错误，链接解析及历史去重，下载／导入／离开迟到结果，推荐列表跨账号与页面请求竞争、目录键盘选择、单条试听卸载取消。受限解包采用分块真实输出预算，拒绝路径穿越、重复文件、超大条目及总量。导入事务先暂存新资产并准备音频，全部完成后同步提交模型；取消、解码／存储失败或期间用户修改原模型时，撤销新资产与本机记录、保留旧工程与音频。难度弹窗退出动画中的取消也能阻止晚到提交。最后复核补齐非法粘贴归属保护：无效链接立即清旧包、禁用加载，等价合法链接不重复下载；新增3项实际事件回归，修前2项失败，修后全部通过。

第一阶段暂存内容单独导出核验：构建、受影响ESLint、170文件／2254项业务测试通过。导出目录不含Git元数据，故仅该导出核验排除依赖受控文件清单的 `repoHygiene`；该测试在真实仓库完整回归中通过。导出时Git换行转换导致fixture文本不一致，恢复与源文件相同的LF字节后通过；临时导出与补丁均已删除。

最终完整仓库181文件／2351项vitest、生产构建、编辑器及受影响前端／测试ESLint通过；后端typecheck与186／186真实workerd smoke通过，含退役接口、OAuth回页与精确CSP检查。主资源 `index-DgCoLY8e.js`、编辑器 `EditorView-CF4zqJaB.js`；未新增依赖、迁移或生产写入。

本机真实浏览器：桌面1280×720及390×844窄屏核验，首页目录与试听内嵌、无首页波形／时长／自动连播，推荐抽屉不遮挡相邻卡片，链接框窄屏换行、页面无横向溢出。独立本机Worker :8791使用最终生产构建和CSP：39804调取成功、绿色就绪、取消难度后缓存保留、重新选择Another导入音频及背景；删除调取缓存、返回首页再进入编辑器仍恢复04:29.640音频。推荐直接下载按钮确实保存39804.osz。此前开发页也验证离开未加载包后再次进入输入为空，仅保留链接历史。实际截图保存在任务visualizations目录 `home-library.jpg`、`home-beatmap-drawer.jpg`、`editor-link-ready-history.jpg`、`editor-link-loaded-history.jpg`，随交付展示；不是示意图。以上为本机验收记录；用户随后完成截图验收并授权发布，生产证据见§2.10。

### 2.9 推荐谱面背面抽屉修订（2026-10-10，本地验收）

用户指出原横排托盘不符，并选定方案２「与卡片等高」。仅调整 `BeatmapCard.css` 与首页网格样式：卡面层级1、抽屉层级0，收起时藏在卡片背面并隐藏命中；悬停／键盘聚焦时向右平移44px，保留4px重叠，240ms过渡，两个34×36px图标上下排列。抽屉与卡片同顶同底，触屏常显，减少动画模式保留。首页、个人主页与他人主页网格均为64px列间距、44px右留白，按钮下载／编辑器打开行为不变。

实际本机浏览器核验：桌面卡片与抽屉均为116px高，抽出后的按钮中心上下排列；光标跨越接缝进入抽屉后仍保持展开，键盘Tab到下载按钮时仍可见。390px窄屏页面宽度与滚动宽度均390px、抽屉右缘351px，无横向溢出；临时尺寸已恢复。实际截图位于本任务visualizations目录 `beatmap-drawer-behind-closed.jpg`、`beatmap-drawer-behind-open.jpg`，分别为收起与展开的真实页面截图，用于用户验收。未新增镜像请求或数据修改，未部署。

用户指出上述截图的卡片圆角造成抽屉接缝断开，随后选定方案１「展开时连成一体」。卡面右侧上下圆角与抽屉同用240ms曲线平滑归零，关闭恢复16px；展开时右边框透明、去掉卡面接缝阴影，抽屉上下边框与卡面使用同一颜色，触屏同步采用贴合形状。真实浏览器确认卡面／抽屉顶部均505px、底部均621px、高度116px，4px重叠保留；跨接缝悬停不关闭、Tab聚焦下载按钮时接缝仍贴合，收起圆角恢复16px。390px窄屏宽度与滚动宽度均390px、抽屉右缘351px，尺寸已恢复。新实际截图为 `beatmap-drawer-connected-closed.jpg`、`beatmap-drawer-connected-open.jpg`，位于同一任务visualizations目录，替代前述展开截图供用户验收；独立只读代码审查通过。

图片衔接再按用户选定方案１「图片边缘渐隐」打磨：新增纯装饰渐变层，置于封面及黑罩之上、文字／按钮之下，宽度 `clamp(56px,22%,104px)`，末端10%完全使用共用抽屉底色，消除硬切线；与抽出同用240ms曲线，收起淡出，触屏／减少动画规则同步。抽屉边框颜色也改为与卡面同用180ms过渡。真实浏览器发现原 `overflow:hidden` 会因放大封面及键盘聚焦出现6px内部滚动、底部露条，改为 `overflow:clip` 后滚动恒0，渐变完整覆盖卡面内高114px；Tab到下载按钮保持同高、渐变及内容不移位。390px窄屏渐变宽60.72px、页面无横向溢出，滚到页面底部操作图标不被帮助入口遮挡，尺寸已恢复。最终实际截图为同一任务visualizations目录的 `beatmap-drawer-soft-edge-open.jpg`、`beatmap-drawer-soft-edge-closed.jpg`、`beatmap-drawer-soft-edge-mobile.jpg`；独立代码及实际截图审查均通过，后续交付采用这一组。

渐隐修订后重新运行完整181文件／2351项vitest、生产构建、编辑器及受影响组件ESLint，全部通过；最终主资源 `index-C1FJrbBH.js`、编辑器 `EditorView-DJCyGeNK.js`、主样式 `index-CXP7qhyC.css`。本次后端未改，186／186smoke与cloud typecheck为§2.8的通过记录，不重复运行。用户随后回复「符合要求，发布到线上」，连同§2.8首页与编辑器链接功能一起上线，详见§2.10。

### 2.10 首页及编辑器重整发布（2026-10-10，生产验证）

用户验收最终截图并明确授权发布，生产代码 `9b1a275`。通过既有 `wrangler-run.cjs` 与代理部署，Worker版本 `9f33ee3f-fb1b-43e2-a8fe-52f6b01eb80e` 于 `2026-10-10T14:37:54.409Z`（北京时间22:37:54）承接100%流量，15分钟cron保留。主资源 `index-C1FJrbBH.js`、编辑器 `EditorView-DJCyGeNK.js`、样式 `index-CXP7qhyC.css` 与验收构建一致。独立预发布复核确认没有数据库迁移、存储规则改动或开发资源混入产物；既有鉴权、配额和待审隔离保持。回滚参照为前一安全版本 `d494f4b8-0e93-47b0-9db3-f3373f7da0c8`，未执行回滚，仍遵守§2.7禁止回旧存储规则版本的边界。

只读HTTP基线13项、发布后14项均通过，脚本与公开字段证据为 `security-audit/2026-10-10/check-home-editor-release-http.mjs`／`production-home-editor-release.json`。首页、编辑器、旧社区入口、后台入口及健康／公开库／推荐均正常；首页引用新的JS资源，三个JS／CSS产物HEAD均200且MIME正确、安全头保留，三个精确Sayo CSP来源生效。热榜接口由200变为预期404，模拟登录仍404。官方45条／Lasse2442条、现有推荐 `Manima ni` 保留；两库音频HEAD的ETag与发布前一致，普通音频仍83719字节；官方静态HEAD未提供Content-Length。没有生产数据库迁移、上传、删除或审核测试，没有真实OAuth登录验收。

实际匿名浏览器已渲染上方音效库／下方推荐谱面；官方Normal→hitnormal展开并显示试听／下载，推荐 `Manima ni` 卡片背面抽屉等高、上下图标、图片柔和渐隐可见。进入编辑器后常驻链接框实际调取39804无视频包成功，绿色就绪及加载／删除可见，随后仅删除本次临时调取缓存，输入及按钮清空；未导入或覆盖生产域名下的编辑器工程，未保存云端。旧 `/community` 实际回到 `/` 并渲染新版首页，控制台warn／error列表为空。本机生产构建的导入／恢复等完整验证仍见§2.8。验收工具曾超时并恢复，未将工具延迟记为网站故障。

生产实际截图位于本任务visualizations目录：`production-home-library.jpg`、`production-home-drawer.jpg`、`production-editor-link-check.jpg`，随交付展示。归档时再次运行完整181文件／2351项vitest、build和受影响ESLint，全部通过，构建资源指纹不变；发布检查脚本的Node语法检查通过。发布前再次只读确认GitHub备份仓库为PRIVATE；交接记录同步当前生产状态。

### 2.11 上线后修订四项（2026-10-10 / 10-11，生产验证）

| 提交 | Worker | 内容 | 验证 |
| --- | --- | --- | --- |
| `fd3bdc8` | `3b50ed17` | 回首页不再重播上次试听（卡片卸载撤销自己的播放请求） | 新增 2 项（修复前复现失败）；同构建本机：试听 → 编辑器 → 回首页，播放次数仍 1，手动再播为 2 |
| `efa4cdb` | `4457743e` | 删除首页 A/B 对比及专用代码 | 同构建本机：音效行只剩试听 / 下载，无「对比」字样，试听正常，控制台无错误；线上主包不含对比代码 |
| `e511540` | `c5e92327` | 时间轴转盘头尾圈，选中只有尾圈蓝虚线环 | 新增 1 项；同构建本机导入 MIMI 选中 84.2–86.8s 转盘，像素检查蓝色只在轨道边框与尾圈 |
| `cd61d6a` | `328eb50a` | 谱面下载认全部 Sayo 节点 + osu.direct 备用，CSP 同步 | 新增 6 项 + CSP 断言；smoke 186／186、cloud typecheck 通过；本机链接 43107：Sayo 正常就绪、模拟 Sayo 失败 12s 经 osu.direct 就绪；线上 CSP 头已含新来源，用户在自己浏览器（走代理）实测可用 |

最终本机回归：**180 文件／2359 项 vitest 全绿**、前后端 typecheck、build 通过。每次部署后 curl 冒烟首页 / 编辑器 / 健康 / 库列表均 200，线上主资源与本地构建一致（最新 `index-C82GWW1k.js`）。浏览器面板无法打开外部网址，浏览器实测均在本机以同一构建进行。

### 2.12 当前进度核对（2026-10-11）

本轮检查进度并更新文档，未修改业务代码、部署或写入生产数据。

- **代码**：当前业务HEAD `b636331`，与 `origin/master` 一致。容量调整 `cc66e72` 将普通用户音效库默认改为50MiB、编辑器默认100MiB；后台两项可调，真实上传与容量回显共用配置，原子预留及管理员豁免保留。数据库已存设置优先于默认；补充只读查询生产 `settings` 表的两个容量键返回空结果，确认无旧覆盖值，采用代码默认。查询读取2行、写入0行、`changed_db: false`；未执行真实账号超额上传探测。已有超额内容不主动删除。
- **上传格式**：`b636331` 在新建／发版选择框去掉 `.osz`，直接与分片上传统一检查名称及包内 `.osu`，覆盖将 `.osz` 改名 `.zip` 的绕过；帮助、教程与回归测试同步。编辑器 `.osz` 导入保留。
- **生产**：只读部署列表确认最新Worker `d91b36c1-3750-44da-bbc5-a20213e6a99b`，部署时间 `2026-10-11T02:35:44.330Z`（北京时间10:35:44），100%流量。首页／编辑器／`/api/health`／`/api/settings` 的GET均200，健康回 `ok: true`；主资源 `index-vsB6YTp5.js` 与本轮构建一致。部署列表不提供对应git提交，资源一致性证明前端构建一致；没有重新执行生产真实登录、上传、云保存或浏览器交互核验。
- **本轮实测**：180文件／2363项vitest、187／187后端smoke、build、cloud typecheck、编辑器及相关前端／测试eslint全部通过。构建主资源 `index-vsB6YTp5.js`、编辑器 `EditorView-DOvynBse.js`、样式 `index-CJBVql0k.css`；开发探针及测试谱面继续排除。真实解码预算探针28／28及依赖audit为此前验证，本轮没有重跑，也没有进行新一轮漏洞审计。
- **域名待办覆盖说明（2026-10-12）**：用户已选择 `hitsoundbox.com` 且已上线，见§2.32。下一条eu.org申请状态仅保留当时历史；即使申请审核通过，也不得自行替换现域，后续换域须用户另行要求。本轮没有撤销或操作eu.org申请。
- **剩余事项**：两个申请域名 `soundbox.cn.eu.org`／`soundbox.eu.org` 的NS查询均为Status 3（NXDOMAIN），尚未生效；仅凭DNS无法确认人工审核进度。域名绑定、OAuth回调变更及国内多地拨测仍依赖域名生效。6503物件大图有内核性能基准，真实Chrome帧率专项尚未系统验证；spinnerbonus奖励音未接，是已知能力限制，未认定为本轮待交付任务。云保存与自定义音效重做均已完成，旧文档里的“暂缓／后续阶段”不再代表当前状态；follow points与已退役功能不列为待办。
- **工作区**：业务源代码无未提交改动；需求与交接文档有本地更新，`.claude/` 为既有未跟踪目录，本轮未改动。

### 2.13 推荐入口仅保留个人主页（2026-10-11，本机验收，现已上线）

用户明确要求：首页不能粘贴链接推荐，只在个人主页推荐。`LibraryPage` 移除添加输入、提交／删除逻辑及本人删除按钮；所有推荐继续展示，试听、收藏、官网链接及下载／编辑器抽屉保留。自己的个人主页及 `/user/<本人osu_id>` 别名继续添加／删除，他人主页仅展示；首页空态、首页／个人页帮助和首页引导同步。服务端原有登录、账号状态、归属、同源及限流规则保留，没有新增基于页面地址的鉴权。

本轮重新运行180文件／2363项vitest、build与受影响eslint，全部通过；构建主资源 `index-xcrbyWxB.js`、编辑器 `EditorView-CZBZj0kw.js`。后端未修改，187／187smoke与cloud typecheck采用此前同日§2.12基线，本轮没有重复运行。

独立无界面Edge实际运行本机生产构建；所有API在本机拦截，使用测试身份及已有公开推荐内容，不写入生产或操作用户现有浏览器。核验匿名、推荐作者、其他账号首页均无输入／添加／删除；个人主页成功添加、清空输入与删除；本人公开主页别名保留入口、他人主页只读；空态指向个人主页；390px窄屏无横向溢出。保留卡片浏览操作与悬停抽屉，页面无运行异常。该证据不能替代真实OAuth及生产写入验收。

证据目录 `ui-audit/2026-10-11/recommendation-entry/`：`verify.mjs`、`checks.json`、`home-recommendations.png`、`home-drawer.png`、`profile-recommendations.png`、`home-mobile.png`。截图已逐张查看；用户随后验收并授权发布，结果见§2.14。

### 2.14 推荐入口发布（2026-10-11，生产验证）

用户对两张实际截图明确回复“符合要求，发布到线上（推荐）”，授权发布已验收的 `989bd7b`。业务代码及产物与验收版本一致，独立只读复核无发布阻碍；没有后端、配置、数据库迁移或生产数据清理修改。发布前确认GitHub备份仓库仍PRIVATE并推送该版本。

Worker `77f63982-f741-49b3-acf8-3dff4e242794`，部署时间 `2026-10-11T03:22:32.810Z`（北京时间11:22:32），100%流量，15分钟cron保留。版本消息含 `989bd7b`；主资源 `index-xcrbyWxB.js`、个人页 `ProfilePage-D2FAd_a0.js`、编辑器 `EditorView-CZBZj0kw.js`、样式 `index-CJBVql0k.css` 与已验收构建一致。发布前回滚参照为 `d91b36c1-3750-44da-bbc5-a20213e6a99b`；沿用既有新存储规则，禁止回滚至缺少这些规则的旧版本。

生产10项只读GET全200：首页、编辑器、个人主页HTML均引用本次主资源；健康 `ok: true`，推荐／库列表及主包／个人页／编辑器包／样式正常。独立匿名Edge真实渲染首页：无推荐输入、添加或删除；原有试听、收藏与悬停下载／编辑器抽屉保留。匿名 `/me` 显示登录门禁；公开用户页正常展示既有推荐且无管理入口；首页帮助已引导至个人主页添加及管理。控制台警告／错误均为空，未进行真实OAuth、添加／删除写入或编辑器导入；本人管理的本机模拟API验收见§2.13。

实际证据同目录：`verify-production.mjs`、`production-checks.json`、`production-home.png`、`production-home-drawer.png`。发布和交接记录同步，未进行其他功能调整。

### 2.15 不同设备适配（2026-10-11，本机验证；后续已验收上线）

用户要求自主检查主流分辨率、保证编辑器物件区不被卡片遮挡、手机点击全屏自动横屏，以及小屏布局按钮可用。原有网站风格、音效与时钟、谱面数据、导入导出、云端保存、账号权限和后端不变。

**实现**：竖屏编辑卡片位于物件区下方，横屏位于右侧，以标签切换／收起；桌面停靠／浮窗继续可拖动和缩放，中央Canvas避让浮窗，空间不足时自动使用标签布局。短屏仅限制呈现的时间轴高度，不覆盖保存布局；Portal与Canvas常驻，旋转保留工程、搜索和布局。桌面提示保持时间轴下24px并预留独立区域，按锚点及自然高度避开Sonner入场动画；手机提示放面板区域。底栏触屏可展开／收起，展开占空间，隐去时控件inert；工具栏可滚动，音量有触屏入口。菜单、链接历史和共享窗口限制在视口内并可滚动。主页导航保留小屏上传，库卡片与长用户名适配；推荐表单避开帮助按钮，帮助位于模态窗口下。六步引导定位前打开对应面板，旋转及Portal换槽时重新测量目标。

**自动横屏边界**：仅用户主动点击并成功进入整页原生全屏后，对触屏手机请求横屏方向锁；退出／离页释放，保护异步取消及后来的锁请求。平台不支持／拒绝时不退出已进入的全屏，并提示手动旋转。方向锁受浏览器能力限制，未用CSS旋转伪装设备横屏，也未声称iPhone／Android真机均已验证。

**自动检查**：183文件／2409项vitest全部通过；`npm run build`、整个 `src/editor`／`tests/editor` 及其他受影响文件eslint通过，差异空白检查通过。新增回归覆盖浮窗避让与窄屏模式、持久布局不被尺寸改变覆盖、短屏时间轴上限、可见视口弹窗边界，以及横屏请求成功／拒绝／退出／异步取消／控制器竞争；引导测试补目标面板与旋转重新查询。未改后端，187／187smoke及cloud typecheck沿用同日§2.12，不冒称本次重跑。

另补全屏迟到请求取消：helper支持AbortSignal并以文档归属防止旧请求清理新的锁；开始离页时即取消（不只等页面退场后卸载），迟到成功自动退出，不再锁键盘或方向。新增11项异步顺序回归，模拟真实React页面跳转链路验证。后台小屏固定侧栏挤压内容也已修正：顶部横向滚动分页、桌面可滚动侧栏、图表等比缩放，搜索／分页允许换行，表格独立横滚；没有管理逻辑或权限变化。

**实际浏览器**：全部使用独立无界面Edge及本机生产构建，API模拟，不接触生产账号或数据。最终主资源 `index-zjdlmuk7.js`、编辑器 `EditorView-CnnWijdG.js`、全局样式 `index-vOxASdmU.css`、编辑器样式 `EditorView-CxF6F7cd.css`。布局矩阵／引导核验构建为 `index-b1fr9GtR.js`／`EditorView-CE57xOwD.js`，后台12场景构建为 `index-DwX2w3b4.js`；随后仅补全屏取消接入，最终构建再次完成26项编辑器交互、交付截图及后台表格菜单核验。没有将先前矩阵记录冒称最终构建全部重跑。

| 检查 | 实测结果／证据 |
| --- | --- |
| 13组尺寸 | 320×700、360×800、390×844、430×932；568×320、640×360、844×390；768×1024、1024×768；1280×720、1366×768、1920×1080、2560×1440。 |
| 117页面状态矩阵 | 首页、推荐、帮助、本人主页、库信息、转载上传、公开主页、编辑器空工程／导入工程。横向溢出、窗口越界、库卡片按钮裁切、物件区被面板／提示侵入、空间不足、Canvas缺绘制、页面异常均为零。`final-measurements.json`、`final-checks.json`；证据按阶段合并，布局验收构建重验26个编辑器状态及320／390／568个人页与上传，85个未变页面保留此前构建记录，各条资源名可核对。 |
| 物件区实际尺寸 | 320竖屏264×206、390竖屏334×267、568横屏292×150、640横屏364×190、844横屏526×216；Canvas同尺寸且检测到实际物件彩色像素。常驻卡片与提示无交集。 |
| 26项编辑器交互 | 手机→横屏／竖屏保留三Canvas身份、搜索及持久布局；菜单／20条历史可滚动；音量键盘调整；工具栏最后按钮可达；底栏触屏展开且不遮挡、隐藏控件inert；关闭／重开面板切换到正确标签；实际原生全屏，模拟方向锁成功／退出及拒绝后保留全屏；模拟延迟全屏请求、开始返回首页后完成，验证退出且不锁键盘或方向；桌面实际拖出浮窗再缩至1366，物件区继续避让。`editor-checks.json`、`verify-editor.mjs`。 |
| 小屏实际入口 | 320／390／430，匿名／本人共6场景：首页导航、编辑器、登录／账号、上传可达；本人实际点上传触发文件选择并进入模拟扫描表单，匿名保留门禁；展开官方→Normal→hitnormal展示试听／下载控件，搜索筛选不越界。`final-topbar-checks.json`、`topbar-check.mjs`。未真实下载远端谱面或上传至生产。 |
| 帮助按钮与提交 | 320／390／568，推荐添加按钮与帮助按钮零交集且实际命中正确；上传窗口遮住帮助按钮，内部滚动后取消仍可点击。`final-overlay-checks.json`、`overlay-check.mjs`。 |
| 14个引导场景 | 320×568、844×390各六步，卡片／全部按钮在屏内；音效库与Hitsound步骤自动切面板并正确高亮；320→1366→320两次切换保留Canvas、4/6步骤与高亮。`onboarding-checks.json`、`onboarding-responsive.mjs`，控制台警告／错误均零。 |
| 后台12场景与入口 | 320／390／768／1366的仪表盘、用户与运营设置，主内容不溢出、图表不裁切；全部11页导航可滚入并真实命中，实际打开日志页。设置只滚动量取，未聚焦或触发失焦保存。最终构建320／390表格横滚后真实打开操作菜单，无越界、管理动作或写请求。`admin-final-checks.json`、`admin-final-table-checks.json`及对应脚本。未验证其他后台业务操作。 |
| 交付截图 | `delivery-phone-portrait.png`、`delivery-phone-landscape.png`、`delivery-desktop.png`来自实际运行，合成谱面用于布局核验；截图未编辑。`delivery-checks.json`、`delivery-screenshots.mjs`。另保留实际提示及浮窗截图。 |

证据统一在 `ui-audit/2026-10-11/responsive/`。独立视觉复核查看了首页、个人页、窗口及编辑器关键截图，修正帮助遮挡后已再次实际命中核验。没有Android／iPhone真机、Safari、真实软键盘或真实OAuth测试；方向锁在实际全屏基础上用模拟API验证，视口旋转通过浏览器尺寸切换验证。没有生产写入、迁移、配置调整或数据清理。

**后续发布状态**：用户已对本节实际截图明确回复「符合要求，发布到线上（推荐）」，代码 `77d0067` 随后已上线；本节保留本机验证边界，真实生产证据见下一节。

### 2.16 设备适配生产发布（2026-10-11）

**授权与版本**：用户实际截图验收后明确授权发布。核对私有备份仓库 `HatsuneMilai-design/osu-sound-library` 的 `isPrivate=true`，推送代码 `77d0067` 后，以既有包装脚本及代理部署。生产 Worker `a549bb2d-ee02-4371-97ab-611d22681a4c`，部署 `390f101c-33db-4081-a867-b42f59c8f4b0`，UTC `2026-10-11T06:42:17.234859Z`（北京时间14:42:17）、100%流量，15分钟cron保留。`production-deployments.json` 保存实际列表。回滚参照是 `989bd7b`／Worker `77f63982-f741-49b3-acf8-3dff4e242794`；不能回退到缺少新存储规则的旧版本。

本次仅前端适配；对比上一上线业务版本，后端、配置、迁移、构建脚本及依赖均无变化。没有生产数据库迁移、内容清理、真实登录或写入探测。发布使用的主资源 `index-zjdlmuk7.js`、编辑器 `EditorView-CnnWijdG.js`、全局样式 `index-vOxASdmU.css`、编辑器样式 `EditorView-CxF6F7cd.css` 均与验收一致。

**真实生产HTTP**：16项全部符合预期，包括首页／编辑器／个人页HTML、健康／公开库／设置／推荐API、6个实际JS／CSS产物、官方／普通音频HEAD和关闭的模拟登录接口。6个静态产物SHA-256与本机验收文件逐字节一致；普通音频仍83719字节，模拟登录404，健康ok。没有仅凭SPA的HTTP 200认定页面已渲染。

**真实生产编辑器**：独立匿名Edge，通过实际API读取；390×844、844×390、768×1024、1366×768分别检查空工程及隔离本机导入合成 `.osu`。42项断言通过：物件Canvas实际有绘制，常驻面板／提示无侵入，文档无横向越界；文件菜单和20条本机链接历史在屏内，三组触屏尺寸的音量入口可打开／关闭，切换Hitsound正常。390转844保留同一Canvas；实际进入及退出Edge原生全屏成功，未模拟方向API，Edge拒绝方向锁时实际显示手动旋转提示并保留全屏。手机首次六步引导的卡片／按钮可达，第四／五步切换到对应标签。没有Android／iPhone真机或Safari验证，Edge全屏不等于手机自动横屏已真机验收。

第一次检查脚本反复直接读应用Canvas像素，触发4条浏览器性能提示；布局、HTTP、全屏和引导均通过，无页面异常。原记录保留于 `production-editor-initial-checks.json`；仅修改核验脚本，用带 `willReadFrequently` 的离屏副本读取后完整复核通过。最终 `production-editor-checks.json` 的页面异常、控制台警告／错误和写请求均为零；没有为消除脚本提示改动线上渲染代码。

**真实生产公共页面**：另一独立匿名Edge读取真实API，390×844、844×390、768×1024、1366×768共12组场景：首页／官方音效及推荐抽屉、帮助窗口、公开个人页。主资源及样式均为本次验收版本，实际公开库／推荐／用户API均200。文档无横向溢出，试听／下载控件与抽屉无裁切或遮挡；下载／编辑器打开按钮仅聚焦与命中检查，未点击。帮助窗口的内部滚动和关闭可达；首页没有添加／删除入口，公开个人页保持只读。页面异常、控制台警告／错误、失败请求和生产写请求均零。帮助在平板上内容已全部可见，不应强制要求溢出；首次脚本修正这一断言后完整重验通过，原记录保留于 `production-public-first-checks.json`，没有产品代码改动。

证据位于 `ui-audit/2026-10-11/responsive/`：编辑器脚本 `verify-production-editor.mjs`／结果 `production-editor-checks.json`／截图 `production-editor-*.png`；公共脚本 `verify-production-public.mjs`／结果 `production-public-checks.json`／20张 `production-public-*.png`。这些生产浏览器仍是CSS视口与触屏仿真，未覆盖Android／iPhone真机、Safari、软键盘、真实OAuth、云保存或生产上传，不能把浏览器方向API的Edge结果泛化成所有手机支持。

### 2.17 电脑端保持适配前原样（2026-10-11，本机验证；后续已验收上线）

**要求与范围**：用户在设备适配发布后明确纠正“为什么要改电脑端的前端逻辑，要保持原样不动”。按适配前业务版本 `989bd7b` 恢复电脑布局和交互；手机／平板增强统一经过 `(hover: none) and (pointer: coarse)` 设备门槛，宽度断点仅在该门槛内启用。电脑即使缩窄窗口，也不启用新增标签布局、浮窗避让、时间轴限高、提示占位或触屏按钮。没有修改后端、配额、权限、音频时钟、谱面数据或云保存语义。

**实现**：恢复电脑DockWorkspace原中央容器及浮窗覆盖关系、TimelineRow原请求高度、FooterDock原悬停浮出行为、Toaster原24px锚点及默认可见数量、VolumeControl原Alt＋滚轮入口和时序。电脑菜单／链接历史使用原绝对定位，全屏无options调用沿用原request／keyboard-lock流程，触控取消及方向锁单独启用。电脑工具栏、底部控件、引导、首页顶栏、个人主页、库卡片、推荐输入及后台的布局恢复；手机／平板保留上一轮的适配。共用设备门槛测试及原样布局／全屏回归已补充。

**自动检查**：最终184文件／2422项vitest全部通过，生产构建、整个编辑器／编辑器测试及所有其他受影响文件eslint通过。先用新增桌面回归看到4项失败，再实施恢复，相关22项测试通过；最终全量结果以重建后的源代码为准。后端未改，smoke187／187及cloud typecheck沿用同日§2.12，不冒称本次重跑。

**真实旧版基线**：将 `989bd7b` 的必要源码导出到忽略目录 `data/desktop-restoration-989bd7b`，不复制 `.git`、不覆盖当前源码，复用依赖构建并用独立4176端口预览。实际产物 `index-xcrbyWxB.js`／`EditorView-CZBZj0kw.js` 与该历史生产版本一致。不能使用上一轮标为baseline的适配后测量替代真正原版。修复最终构建在4173运行，主资源 `index-BCu6pFlT.js`、编辑器 `EditorView-wHbKPRHR.js`、全局CSS `index-0N6ezRYb.css`、编辑器CSS `EditorView-BzY5xeXx.css`；最终截图与测量确认为这些资源。

**电脑编辑器对比**：独立Edge，六个尺寸1280×720、1366×768、1920×1080、844×390、640×360、390×844，全部 `hasTouch:false`／`isMobile:false`，实际确认hover／fine为true、coarse为false。每尺寸9状态：实际提示、默认布局、文件菜单、视图菜单、链接历史、Alt＋滚轮音量、相同保存浮窗、底栏隐藏、底栏悬停展开，共54对。DOM几何、20项计算样式、按钮与tabIndex、三个Canvas的尺寸及跨交互引用、保存布局、实际提示数量与几何／样式全零差异，页面异常零。1366默认截图已实际查看，视觉一致。原电脑390px窗口物件区零宽等旧限制原样保留；视口外入口通过DOM触发仅测量旧版弹层，不能据此宣称旧版窄电脑窗口均可用。

**公共页面对比**：另一独立Edge，同一模拟账号与数据；1366×768、844×390、640×360三电脑尺寸×7场景，共21对、900节点，几何及计算样式零差异。覆盖首页顶栏／帮助、本人主页库卡片／推荐输入、编辑库窗口、公开主页、后台仪表盘图表／导航及用户页。390×844触控手机的4项入口／帮助／推荐输入／上传窗口检查通过。控制台警告／错误及页面异常零；1条上传扫描请求在本机API路由内拦截，仅返回模拟响应，没有真实上传或生产读写。初次核验因多header选择器停下，修正核验选择器后完整重跑；没有为了通过核验再改产品代码。

**保留手机适配**：22项编辑器实际交互通过，覆盖纵横屏布局、常驻卡片／提示与物件区关系、菜单／历史、音量、标签／工具栏、底栏、全屏与延迟离页取消。六步引导在320×568及844×390共12场景、另2次旋转通过。交付截图另导入合成 `.osu`，实际关闭测试音频提示与导入提示后截图，未编辑图片；390×844、844×390的物件有实际绘制，常驻面板没有侵入。原生全屏实际调用，方向锁及异步拒绝／取消用模拟API核验；没有Android／iPhone真机、Safari或软键盘验证。

证据集中在 `ui-audit/2026-10-11/desktop-restoration/`，总览为 `AUDIT_REPORT.md`；旧版／修复版各54张实际编辑器截图与JSON，公共页面对比脚本／JSON及截图，手机22项、引导14场景和交付截图均保留。上述页面验证为本机隔离浏览器和模拟API，不是新生产验收；本机验收时生产仍为 `77d0067`。用户后续对修正版 `40206b8` 的实际截图明确验收并授权发布，真实生产结果见下节。

### 2.18 电脑原样恢复发布（2026-10-11，真实生产核验）

**授权与发布**：用户对实际旧版／修正版截图明确回复“符合要求，发布到线上”。只读确认GitHub `HatsuneMilai-design/osu-sound-library` 仍为private=true，推送 `40206b8` 后使用现有构建／wrangler包装及代理部署。Worker `71c33b16-6595-46a6-aeaa-e070eb0846e0`，部署 `a0647916-7138-4b50-bf33-385b7e7cabae`，UTC `2026-10-11T07:15:43.667883Z`（北京时间15:15:43）、100%流量、15分钟cron保留。发布重新构建所得 `index-BCu6pFlT.js`／`EditorView-wHbKPRHR.js`、`index-0N6ezRYb.css`／`EditorView-BzY5xeXx.css` 与用户验收完全一致。

**范围与回退**：与上一生产业务版本对比，后端、部署配置、迁移、构建脚本与依赖均没有变化；没有生产数据库迁移或内容清理。回滚参照 `a549bb2d-ee02-4371-97ab-611d22681a4c` 会重新带回其电脑端适配改动，因此通常优先前向修复；真正旧版电脑基线仍为 `989bd7b`，不能把回退上一Worker当作恢复用户目标。没有执行回滚。

**HTTP**：16项真实只读请求全通过：首页／编辑器／个人页HTML、健康／公开库／设置／推荐API、6个实际JS／CSS产物、官方／普通音频HEAD及已关闭的模拟登录。六个静态产物SHA-256与本机验收文件逐字节一致，普通音频仍83719字节，健康ok，模拟登录404。

**编辑器**：独立匿名Edge，真实API，无API或方向锁模拟，55项断言全通过。电脑1366×768及窄PC844×390均hasTouch=false／fine=true，实际物件区、时间轴、底栏与真正989基线测量一致，无触控标签、新音量按钮或提示占位；隔离本机合成谱面有真实物件绘制。触控390×844、844×390、768×1024保留适配，常驻卡片／状态提示不侵入物件区；菜单、20条本机链接元数据历史、音量及六步引导可用。390旋转844保留三个Canvas引用及保存布局。电脑与触控均实际进入／退出整页原生全屏；Edge拒绝方向锁时实际提示手动旋转，保留全屏。页面错误、控制台警告／错误、失败请求及生产写请求均零。

**公共页面**：另一独立匿名Edge，电脑1366×768／844×390及触控390×844／844×390／768×1024五配置，共15组首页／官方目录／推荐抽屉、帮助、公开个人页检查通过。电脑原TopBar类／帮助z80／个人页24px留白与原不换行结构恢复；触控沿用z40、移动留白与自适应排版。推荐抽屉按钮中心实际可命中、无裁切，首页无添加／删除推荐入口；真实GET API均200、资源与本次验收一致。真实内容与本机模拟内容不同，不冒称公共页各数据节点均与mock旧基线同尺寸。页面／控制台异常、失败请求及生产写请求均零。

证据在 `ui-audit/2026-10-11/desktop-restoration/`：`production-deployments.json`、`verify-production-http.mjs`／`production-http-checks.json`、`verify-production-editor.mjs`／`production-editor-checks.json`／`production-editor-*.png`、`verify-production-public.mjs`／`production-public-checks.json`及25张公共实际截图。桌面编辑器／首页和手机提示／抽屉截图已实际查看。未登录、不云保存、不上传、不点击谱面下载或推荐试听；合成谱面只导入隔离本机缓存。本轮仍是Edge视口／触屏仿真，Android／iPhone真机、Safari、软键盘及真实OAuth未验证，不能把原生全屏／方向锁结果泛化为所有手机支持。

### 2.19 交互审查与修复（2026-10-11，已上线）

三路只读审查确认 16 个交互问题（去重 13 类），用户选择「三批全部修」。逐项修复、单独提交（`fba51b7` → `842770e`），本机逐项实测后经用户授权部署：Worker `78d18491-d340-4eff-916c-7f2037de2fc3`，主资源 `index-7RrSIUY4.js`、编辑器 `EditorView-Demn2NB0.js`。后端未改，未跑 smoke。

| 批次 | 问题 | 本机实测 |
| --- | --- | --- |
| 一 | 编辑器弹窗挡不住背后快捷键 / 滚轮 / Esc | 难度选择框 Esc 关闭；导入报告开着 Ctrl+A / Delete / Space / 滚轮不作用（645 物件保留、时间不动）；拖入加音效浮窗开着 Delete / W / 滚轮无效，Esc 关闭且选择与「同时应用」勾选保留 |
| 一 | 首页搜索旧结果覆盖新结果 | 模拟 kick 慢 / kicknormal 快：旧请求被中止，显示新结果 |
| 一 | 三种试听叠加、音量不跟随、离开继续响 | 音效卡片 ↔ 谱面预览互相停；预览音量 0.8 跟随顶栏；进入编辑器预览停止 |
| 一 | 「打开音效库」落空、收藏文件落空 | 他人主页点 Lasse 音效库 → 首页自动选中第一个目录并列出音效 |
| 二 | Shift+滚轮不动 | 横向报的 Shift+滚轮使时间前进约 4 倍步进 |
| 二 | Ctrl+C 被吞 | 导入报告选中文字后 Ctrl+C 不再被拦截 |
| 二 | 滑块 / 复选框焦点让快捷键失效 | 焦点在滑块上按 W 切换 Whistle；Space 保留原生 |
| 二 | 序号框 1 → 13 | 删除再输 3 → 失焦提交 3，预览 `normal-hitclap3.wav` |
| 二 | 后台设置空提交 / 不回滚 | 走过 5 个字段 0 次提交；清空后被拒、退回 200 |
| 二 | 标题条松手弹窗 | 标题条上松手不弹窗、不出遮罩 |
| 三 | 搜索结果键盘 / 触屏 | Enter 选中 Drum/hitnormal；按钮含 hover:none 常显类 |
| 三 | 触屏菜单切换、封面地址释放 | 单测 + 代码核对（触屏真机未测） |

门槛：189 文件／2447 项 vitest、前端 tsc、build 通过；全量 `eslint src` 仍为既有 6 条（与本轮无关）。新增测试：`editorModal`、`latestRequest`、`auditionGate`、`firstSoundCategory`、`commitNumberInput`、`wheelSeek`（seekWheelDelta）、`shortcutManager`（文字选区让位、isTypingTarget）。生产：首页 / 编辑器 / 个人页 / 后台 / 健康 / 库列表 / 设置 / 官方音效 8 项 200，线上包含新代码；浏览器面板打不开外部网址，浏览器实测均在本机同代码进行。

未坐实、未处理的疑点：Playfield 拖框指针捕获丢失无兜底；触屏滑块 pointercancel 时音量撤销事务收尾；Windows Chrome 下 Alt+E/F 是否同时打开浏览器菜单；离开弹窗连点「保存并离开」的竞态；版本管理弹窗大文件只走直传；退出登录请求失败无 catch；编辑器拦下后退时历史顺序；首页无限滚动哨兵在视口余量内不再触发；细分线 + / − 在触屏上无悬停；悬停 + 时播放中钮不跟线。

### 2.20 编辑器全选卡顿修复（2026-10-11，已上线）

用户反馈全选物件很卡。测量（MIMI 645 物件，本机 Chrome，真实渲染器）：全选动作本身约 23ms（选择 2ms + React 提交 21ms），不是卡点；全选后每帧装饰层要画 889 个蓝虚线选中环，逐个矢量描边 11.8–15ms / 帧（无选中 0.4ms），播放 / 拖动 / 跳转时掉帧。用户要求参考 ppy：lazer 全选同样保留并绘制全部选区框，靠固定尺寸 RingPiece 四边形合批。改为预渲染精灵盖章（`9947c17`）：同场景 2.7ms / 帧；对比画面在非整数位置平均 alpha 差 10/255、1.6% 像素差 > 25%（重采样边缘略软），截图外观一致。曾试「所有环合成一条路径一次描边」，反而 49.7ms，弃用。

门槛：190 文件／2450 项 vitest（新增 `selectionRingSprite` 3 项）、tsc、build 通过。部署 Worker `ba000c52-8664-4b66-b89f-1ad1e929ef75`；生产首页 / 编辑器 / 健康 / 库列表 200，主资源 `index-5P3CHFCD.js` 与本地一致，编辑器包含新代码。浏览器实测在本机同代码进行。

### 2.21 滑条节点点选与圆圈统一（2026-10-11，已上线）

用户要求删除「滑条头 / 折返 / 尾过了节奏点就不可选中」的规则，改为与圆圈相同：只要还没完全消失都可选。`sliderParts.hitTestObjectPart` 节点过滤由「time > 节点时间」改为「time − 节点时间 > 700ms」（与圆圈 editor 渐隐窗、visibleAt 一致），完全消失后才让位给重合位置的下层节点；身子规则不变（endTime+240 起不可选）；时间轴物件行本就不受此限。提交 `42fe1b3`。

单测改写 `sliderParts` 对应用例（过点 600ms 仍命中头、700ms 边界、701ms 露出折返 2、gameplay 同规则、身子边界不变）；190 文件／2450 项 vitest、tsc、build 通过。本机浏览器：MIMI 5.664s（3 号滑条头 5.368s 已过点、正在渐隐）点头 → 整选，再点 → 「选中 1 个 · 头」红圈聚焦。部署 Worker `8914c28e-1a6a-46b2-97e8-85cf0f329765`，生产首页 / 编辑器 / 健康 / 库列表 200，主资源 `index-CpOkQo0n.js` 与本地一致。

### 2.22 引导教程整改（2026-10-11，已上线）

用户要求检查全部页面引导。第一版（先问熟不熟悉、两条分支）被用户否决：不要新手版，只介绍与 stable / lazer 不同之处，简短、只写 Ctrl → Alt 一处快捷键，多层级界面临时调出再聚焦；第二轮要求右键快速加音效分步引导。终版编辑器 9 步（见 AGENTS.md「引导教程整改」），提交 `f9a1dc5`。

单测：`tutorial`（步骤表、仅一处快捷键、文案长度、演示步目标）、`tutorialInteraction`（演示事件派发、等渲染后量位、卸载收起）、`tutorialGate`；190 文件／2454 项 vitest、tsc、build 通过，改动文件 eslint 通过（全量仍为既有 6 条）。本机浏览器（vite dev，MIMI）逐步截图：「+」与红线 / 绿线菜单、拖音效动画（落点出波纹）、「功能」菜单展开、右键点到真实滑条、右键拉粉色框；结束后演示界面全部收起。部署 Worker `943cb4e8-a43d-4552-9c6c-3907807b9a92`：生产首页 / 编辑器 / 健康 / 设置 200，主资源 `index-D04wLEG8.js` 与本地一致，编辑器包含新文案；生产构建（dist）在本机浏览器走完 9 步、三种光标演示均出现。浏览器面板打不开外部网址，未在线上页面直接点按。注意：后台标签页视口为 0×0 时目标尺寸为 0，引导会按既有容错跳过该步，测试须在可见标签页进行。

**上线后修订**：用户反馈 Alt 一步被自动跳过。复现：Hitsound 卡片关闭后该卡片不在页面上，第 3 步约 1.2s 后被跳过（②设好预设同理）；1920×1080、1366×768 卡片打开时均正常。修复 `00845e7`：这一步需要的卡片引导期间临时打开、离开恢复，保存的布局不变；触屏标签映射同步认 editor-additions。新增单测 `tutorialPanelsOf`、「目标在关着的卡片里时通知打开」；190 文件／2456 项 vitest、build 通过。本机浏览器：关闭 Hitsound 卡片后第 3 步正常高亮 Additions、第 4 步卡片收回、第 8 步再打开、跳过后收回，`osl-editor-layout` 前后一致。部署 Worker `12dc0540-da3c-466c-9b63-0a7098c46968`，生产首页 / 编辑器 / 健康 / 设置 200，主资源 `index-w1umz-hv.js` 与本地一致。

### 2.23 推荐谱面排版优化与改名（2026-10-11，已上线）

用户反馈推荐卡片排版和间距不好看、展开后抽屉图标贴边，并要求「推荐谱面」改为「玩家推荐谱面」。改动：抽屉 44→52px（`--beatmap-tray-reveal`），图标 36×36、两侧各 8px、上下居中；首页与个人页网格两侧对称留边，展开后抽屉离区块外框 13px；卡片内标题 15px、标签 / mapper / 播放行分层，播放行贴底；标题与卡片间距收紧。首页标题、帮助弹窗、首页 / 个人页引导文字同步改名。190 文件／2456 项 vitest、build、改动文件 eslint 通过。本机浏览器以两条完整模拟推荐数据实测 1200×700 两列与窄屏单列：左右缩进 65 / 65px，展开时图标左右间距 8 / 8px、两图标间距 10px。部署 Worker `2a54bd5d-5a08-4e9f-a3b6-64d4ac08fec2`，生产首页 / 编辑器 / 健康 200，主资源 `index-Cz3EqUw6.js` 与本地一致。

### 2.24 推荐谱面选难度与推荐语（2026-10-12，已上线）

用户要求推荐谱面时选择具体难度（不选就推荐谱面集首个 std 难度），推荐语限 200 字符并规范化（去首尾空白、统一换行符），可修改自己的推荐语。后端新增 `GET /api/beatmapset/:setId/difficulties`（按物件数排序、只返回 std），`POST /api/recommendations` 接受 `beatmap_id` 并落库（原 `beatmapset_url` 兼容；推荐语超长 422、不存在 422、非 std 422），`PATCH /api/recommendations/:id` 改推荐语（空白转 null、超长 422、他人 403）。前端弹窗列表选难度（只一个难度不弹），推荐语 textarea maxLength 200。Smoke 新增多难度谱面集 stub（39805，6 个难度故意乱序 + 混入 taiko）与两项测试（选难度、推荐语 PATCH）；189 项通过。部署 Worker `cc3f118a-939e-465f-9fd9-ff506c151ed5`，主资源 `index-C9d2ZkJ-.js` 含「玩家推荐谱面」；生产首页 / 编辑器 / 健康 200。

### 2.25 详细时间轴定位条播放抖动（2026-10-12，本机修复，未发布）

原因：同一帧在居中、帧签名和绘制定位条时分别读取推进中的画面时钟，绘制耗时与动态输出延迟使白条偏离本帧中心。唯一业务文件 `TimelineCanvas.ts` 改为每帧一次时间快照，共用到这三处；保留原 `timeToX`、内容范围限制、帧门控、播放／暂停／scrub／平滑跳转、音频排程及全部布局和绘制样式。

新增真实渲染链路回归 9 项，修复前 6 失败／3 通过，修复后全过；全量 191 文件／2467 项 vitest、build、`eslint src/editor tests/editor` 通过。真实浏览器探针五组共 900 帧，原实现最大相邻跳动 1.368px，修复后偏移及跳动均为 0；未加探针外部快照的业务路径共 540 帧独立归零。实际编辑器整页刷新后验证播放、暂停、2.00×→4.50× 放大、拖动及滚轮定位。刷新前后三张 Canvas 与 36 个可见控件的尺寸／位置／文字完全一致。范围、原始数据、实际截图和验证边界见 `ui-audit/2026-10-12/timeline-jitter/VERIFICATION.md`。尚未发布或验证生产、移动真机及云端业务；不据此宣称全部画面运动或各设备帧率均已验证。

**ppy 官方对照补查（2026-10-12）**：固定 `ppy/osu` 提交 `adfbb1ca25f7836f0f3577faac334469e6e9e8ae` 与 `ppy/osu-framework` 提交 `cdd182d326f62f659cbbf6a68b3b67202132043b`，核对 FramedClock、InterpolatingFramedClock、编辑器 Timeline／EditorClock，确认本次局部快照满足同帧稳定取时原则。原全局时钟架构、暂停视口行为及布局保持原样，不能宣称全站与官方一比一。只补两项真实渲染回归（seekSerial 无动画补帧、视口限制下白线按真实时间映射），该文件 11 项、全量 191 文件／2469 项、build 及编辑器／测试 eslint 全过；业务代码未再改，900 帧测量沿用本节已记录的实测。来源、固定版本及边界见 `ui-audit/2026-10-12/timeline-jitter/PPY_REVIEW.md`，仍未发布。

### 2.26 按 ppy 固定中央当前时间线（2026-10-12，已验收，发布见§2.27）

用户在 §2.25 的取时修复后澄清要查看 ppy 如何固定白线，并进一步要求「都按照ppy的方法来做」。按已固定官方源码的 `CentreMarker`／`Timeline` 结构，定位线移到独立 DOM 覆盖层，位置由视口中央布局决定；内容 Canvas 不再画白线，波形／刻度／物件每帧使用一次时间快照滚动。相关命中／光标／快速加线避让统一到中央，暂停／直接 seek／平滑跳转都跟随，Alt 缩放以中央时间为锚点。scrub 由指针位置决定目标，直接交时钟夹紧并用实际值对齐；无音轨自由播放与拖动不会被手动视口范围夹回。旧 `followClock` 源及 4 项旧测试移除；音频、排程、21ms 偏移、保存及无关功能／布局未改。

**用户验收**：实现提交 `402a060`。2026-10-12 在提供实际截图及本机验证结果后，用户对「白线独立固定，内容随时间滚动；原布局保持一致，目前尚未发布」的验收选项明确回复「符合要求」。该回复仅完成本机验收；用户随后另行明确要求「发布」，生产结果见§2.27。

TDD：更新后的时间轴 20 项在实现前全部失败；独立复审发现无轨范围外拖动跳回边界，新增第 21 项先复现 `250ms`（预期 `9900ms`）再修正。视口新增 1 项隔离时钟跟随与手动 clamp 的回归先失败再通过。最终时间轴 21 项、针对性 4 文件／86 项全部通过；全量 **190 文件／2476 项** vitest、`npm run build`、`eslint src/editor tests/editor`、`git diff --check` 全过，独立定向复审通过。最终主资源 `index-Bie8FRHA.js`、编辑器 `EditorView-DZ4BLKps.js`、编辑器样式 `EditorView-C8L4W6-B.css`；开发探针照常排除生产构建。

真实浏览器探针：645 个物件、合成波形、墙钟／真实 AudioContext＋动态输出延迟，共 3 组×180＝540 帧，不加外部冻结快照。DOM 标记偏中心、相邻帧位置跳动、内容中心与当帧时钟误差全部为 0，每帧一次取时。编辑器最终源码整页刷新后验证真实曲目播放／暂停、2×→4.5× 放大、拖动（01:28.043→01:27.851）、滚轮平滑定位（最终01:28.348）与窗口变宽／还原；标记中心随宿主695px→1318px→695px 始终准确。原窗口三张 Canvas 与38个可见控件的文字、尺寸和位置全部一致，覆盖层不占布局空间。

本机证据／边界见 `ui-audit/2026-10-12/timeline-jitter/CENTRE_MARKER.md`、`measurements-centre-marker.json`、`layout-before-centre-marker.json`／`layout-after-centre-marker.json`、`centre-marker-resize.json` 和实际截图。本节不覆盖生产（见§2.27）、真实 OAuth／云保存、移动真机或不同真实 DPR；DPR由回归测试覆盖。本机未记录时间轴渲染错误；已有音频调试告警与未启动后端的请求限制沿用 §2.25。不能据此宣称所有设备帧率／全部内容动画均已验证。

### 2.27 时间轴定位条修复发布（2026-10-12，已上线）

用户完成截图验收后明确要求「发布」。发布 HEAD `d3b9f0c`，实现 `402a060`；发布前独立只读复核相对上一生产记录 `818c9e1` 的范围，后端、依赖、配置、构建脚本及迁移均无差异。沿用§2.26最终190文件／2476项、ESLint及独立复审结果（之后仅改验收文档），本轮重新执行正式build与Worker dry-run通过，产物文件名与验收版一致；开发探针不进入生产。

Worker **`6686538a-d970-424e-b34a-830027ba056c`**，部署 `5cc7ae73-e1e8-4c33-a892-d4f95fb71a1a`，`2026-10-12T06:46:12.297796Z`（北京时间14:46:12）发布、100%流量；原15分钟cron保留。主资源 `index-Bie8FRHA.js`、编辑器 `EditorView-DZ4BLKps.js`、全局样式 `index-3rE9ClbI.css`、编辑器样式 `EditorView-C8L4W6-B.css`。部署信息见 `production-deployments.json`。

真实生产只读HTTP **16／16通过**：首页／编辑器／本人页SPA、健康／公开库／设置／推荐均符合预期；主脚本、编辑器、两份CSS、后台与公开主页6个资产逐字节SHA-256等于本机验收构建，编辑器样式含独立中央标记；官方及普通音频HEAD仍为audio类型，普通音频83719字节；模拟登录404。脚本为 `verify-production-http.mjs`，原始结果 `production-http-checks.json`。

实际生产内置浏览器：官方目录与Lasse分组正常，编辑器教程开场／跳过及完整界面正常；60个物件的合成`.osz`仅在浏览器本机导入，报告确认无音频、静音编辑。播放由00:00.000推进至00:21.198，按钮为「⏸ 暂停」；到谱面末尾后自动暂停，显示01:00.702，标记中心347.5px与695px宿主中心一致、误差0px，position:absolute／pointer-events:none。截图 `production-editor-centre-marker.png`／`production-timeline-centre-marker.png`、结果 `production-browser-checks.json`，本轮浏览器warn／error日志为空。浏览器连接曾多次超时，但后续已取得实际导入、播放状态与截图；不把超时本身当作业务故障或通过证据。

范围与边界：没有数据库迁移、生产数据清理、上传／推荐写入或云保存操作，没有真实OAuth、含音轨的生产工程、移动真机或不同真实DPR核验；真实音频时钟／波形及逐帧540次测量沿用§2.26本机证据，线上没有重跑该逐帧探针。回滚参照为上一Worker `cc3f118a-939e-465f-9fd9-ff506c151ed5`，本轮无需数据回退；不得退到缺少既有存储安全规则的旧版本。发布记录与代码备份保持私有。

### 2.28 本地测试与生产隔离（2026-10-12，已授权上线）

**用户要求**：检查测试用的东西是否上线，测试内容不需要上线，本地和正式环境分开。保留正式引导、业务导入、已验收定位条与其他布局／功能；不往生产写测试数据。

**修正前事实**：30项生产只读HTTP检查通过，全部现役JS／CSS与原dist哈希一致；详细编辑器JS含fixture地址、DEV菜单／导入器、演示节拍器及本地音频输入。测试谱面、音频、probe、ui-audit夹具地址返回SPA HTML或404，没有返回测试资源；`/api/auth/mock`为404。Worker本机构建含假登录实现，仅由运行时开关关闭。不能将“线上有开发实现”误说成“测试谱面已经上传”，也不能仅以菜单隐藏宣称开发代码已剔除。证据为 `production-before.json` 与 `local-before.json`。

**修正**：

- 前端DEV定义、菜单、处理器、动态段、隐藏input、fixture导入、合成音轨和诊断状态编译门控。真实EditorView entry生产bundle断言全部DEV标识消失、demoTrack模块0输出；开发bundle保留，正式导入／中央定位条／引导动画保留。
- 正式Worker编译常量默认false、源码未注入时也默认关闭；实际bundle完全移除假登录路由、实现、开关及提示。独立本地bundle要同时满足运行时开启及HTTP loopback；正式主smoke误配变量仍404，无会话及用户写入。
- public资源默认不复制，只复制50个已登记正式文件；未登记测试文件即使藏在fonts／samples目录也不复制，本地源文件保留。正式构建及Worker生产构建前检查文件清单、缺失正式资源、JS中的DEV标识；Worker构建后检查假登录。旧正式构建被两层guard实际拒绝。
- wrangler.dev.toml／dist-dev独立，D1／R2 remote=false；原本机标识／工作目录／默认state路径保持。开发配置部署、版本上传、远程资源命令与--remote在CLI加载前拒绝；npm入口统一wrapper。种子脚本在任何请求前拒绝公网BASE，健康／重建不跟随跳转，假登录仅手动读取本机302并验证Location；测试及开发产物不进入部署目录。

**本机验证**：195文件／2563项全绿，新增87项（真实前端编译11、后端／seed19、wrapper41、正式资源16）。前端编译与后端mock／seed／wrapper先红后绿；完整回归发现源码直接import时缺少编译常量，按默认关闭修正后全量通过。build、受影响前端及新增测试ESLint、cloud typecheck、191／191真实workerd smoke与正式Wrangler dry-run通过。独立本机8795＋`.wrangler/isolation-auth-check`实测health200、mock302、me200、logout200，已停服务器，未触碰旧本机数据。既有auth／worker的73条ESLint问题未作无关类型重构；新增代码及声明规范通过。50个正式public文件SHA-256及两份CSS与原构建全部一致，正式前端66个文件，主资源 `index-wbhZvXds.js`／编辑器 `EditorView-CawnlQrG.js`。

**边界与发布**：没有生产OAuth、云保存、种子写入或测试文件上传，没有数据库迁移。生产只读证据脚本明确只GET／HEAD，不在生产浏览器导入测试谱面。修正前Worker `6686538a-d970-424e-b34a-830027ba056c`；正式发布与复核结果在本节追加。所有本轮证据见 `ui-audit/2026-10-12/test-isolation/`。

**上线结果**：实现与证据提交 `5660eca`，已推送既有Private仓库。首次部署请求被自动审批以本轮缺少明确上线授权为由在命令启动前拒绝；用户随后通过原生确认明确选择「发布这份隔离修正」。发布HEAD `9c2a63f` 相比功能提交仅3份待发布文档6行变化，源码／配置一致。Worker `a45a9b3e-95a8-43a8-b23b-2197f090da48`／部署 `55796069-f662-427d-a0e0-611ba9c85b8d` 于 `2026-10-12T08:08:33.181642Z`（北京时间16:08:33）上线，100%流量、15分钟cron保留。正式配置的前端构建前及Worker构建后guard通过；上传11个变化的正式文件，未上传测试素材。

**生产只读复核**：30／30项通过；首页HTML、全部12个现役JS／2个CSS SHA-256与本机一致，全部DEV标识为空；编辑器、健康、公开设置200，10个测试素材／probe路径返回SPA HTML／404而非测试文件，probe页面正文与首页HTML哈希一致；`/api/auth/mock`404。正式官方音效HEAD为200 audio/wav，ETag与修正前一致。证据 `production-after.json`／`production-deployment.json`。实际浏览器编辑器加载新主资源；DEV菜单不存在、测试音频input数量0、两个正式导入input均保留，中央标记10×123px；warn／error为空，截图与结果在 `production-editor.png`／`production-browser.json`。浏览器可恢复此前本机缓存（截图物件不是本轮云端上传）；本轮没有浏览器测试导入、登录、云保存或生产数据写入。未重复此前540帧抖动测量、真实OAuth／音轨或移动真机测试；两份CSS及50个正式资源哈希保持，业务回归以本轮2563项及191smoke为据。前版Worker为 `6686538a-d970-424e-b34a-830027ba056c`，回滚会恢复开发实现残留，优先前向修复。

### 2.29 测试／生产隔离再次自检与补漏发布（2026-10-12，已授权上线）

用户要求「再次自检问题」。独立复审发现四类遗漏并本机修正：正式CLI可用`--assets`／位置入口／`--script`换到未检查的public或开发Worker；本地remote短别名、组合／点号语法与tunnel未拦；排程器仅供诊断的Map／计数仍进入现役JS；无已知DEV标识的额外assets脚本可被接受。发布工具现校验唯一正式配置及真正输入，默认显式配置、保护`--`位置与临时输出；本地参数统一解析、拒绝所有远程／隧道和关闭本地覆盖；排程诊断DEV门控；生成资源沿实际HTML/import/preload引用检查，额外无引用脚本拒绝。均未改变布局、时钟、正式导入／引导／保存及真实排程／播放语义。

最终**198文件／2639项**、build、受影响ESLint、Node语法／diff及真实生产dry-run通过，新增76项，关键问题均先红后绿。100音效真实编译运行比较：生产诊断Map分配／写入／遍历从1／100／4950降至0／0／0，DEV原样，声音时间／音量／次数及重排／取消一致。50正式public资源及两份CSS哈希保持，14个生成资源全部被引用，前端66文件；新主资源`index-CvVURVmj.js`、编辑器`EditorView-BoiT3jTh.js`。独立本机内存D1／R2＋Vite代理验证会话链，不触碰旧数据。后端业务源码未改，191smoke及cloud typecheck沿用§2.28，未重复；production/dev实际bundle断言本轮通过。

**发布前线上检查**：31项只读核对确认此前fixture／开发入口标识、测试路径及假登录问题未复发，旧泄漏JS返回当时SPA；随后新诊断GET确认当时现役`EditorView-CawnlQrG.js`仍有recentScheduled，哈希与已发布包一致。最初31项检查未涵盖新诊断标识，不能用它声称全部诊断已清除。四类复现、边界及原始证据见 `ui-audit/2026-10-12/test-isolation/SELF_RECHECK.md`。`production-recheck.json`、`production-diagnostic-recheck.json`及`recheck-build.json`保留为发布前记录，不改写历史结果。

**上线结果**：用户通过原生确认明确选择「发布这次补漏」。发布HEAD `6168caa`，Worker `551cf8f0-c84c-4c2d-af2a-e3eab3c7ab05`／部署 `87ca9588-3f60-453f-a1e4-f71bc8f1c0e4` 于 `2026-10-12T09:25:23.098717Z`（北京时间17:25:23）上线、100%流量，15分钟cron保留。收紧后的wrapper与前端／Worker正式产物guard通过，上传11个变化的正式文件；未上传测试素材。独立只读复审确认产品代码仅排程诊断门控、资源与CSS保持。证据 `production-followup-deployment.json`。

**发布后只读核验**：32／32项通过：首页HTML、全部12个现役JS／2个CSS SHA-256与验收包一致，recentScheduled及全部DEV标识为空；编辑器、健康和公开设置200；10个测试素材／probe路径为SPA HTML／404而非测试文件，probe正文与首页一致；假登录404，官方音效HEAD200 audio/wav且ETag与上版一致。两份旧编辑器JS（DZ4BLKps、CawnlQrG）返回当前SPA HTML，均无诊断／开发代码。证据 `production-followup.json`，与§2.28历史`production-after.json`分开保存。实际浏览器加载`index-CvVURVmj.js`，DEV菜单不存在、只有正式`.osu`／`.osz`两个导入input、中央标记10×123px（x611／y49），warn／error为空；证据 `production-followup-browser.json`／`production-followup-editor.png`。临时页已关、用户本机页保持；截图物件可来自此前浏览器本机缓存，本轮没有测试导入／上传、生产登录、云保存、数据库迁移或生产数据写入。未重复540帧抖动测量、真实OAuth／音轨或真机测试；业务保持以2639项实际回归、资源哈希及既有191smoke为据。前版Worker `a45a9b3e-95a8-43a8-b23b-2197f090da48`，回滚会恢复排程诊断残留，优先前向修复。

### 2.30 编辑器云端地图发送（2026-10-12，已验收上线）

用户逐项确认任意云端文件与历史版、ID／名字查找、全站到达提示、独立本机副本与显式保存、未保存替换三选项及７天保留。实现提交`111e258`。文件菜单新增发送／收到的地图；接收窗口提供稍后／拒收／接收，下载中断可在收件箱继续打开。正式布局／时钟／播放／原保存语义保留。

后端新建transfer快照和blob引用表，requireWriter、账号锁、发送限流、20项活动发送／100项收件箱原子上限；收件人按内部ID＋osu ID校验，blob只限accepted、未过期且属于该快照的SHA。原版删除／20版历史淘汰后仍可接收，完成／拒收／过期幂等清理；整组无引用blob与转终态／撤pin在同一事务登记删除待办，首个R2失败或登记D1失败均不丢待办，保留其他保存共享文件。迁移0012仅建表；首次请求或cron可幂等ensure，本轮未执行手工生产迁移。

前端下载校验每份SHA、资源预算及地图形状；先准备音轨、背景与内嵌样本，再落盘新ID并同步切换模型，去掉发送者云同步标记。取消／失败不丢弃原图，成功后才提交放弃修改；旧快照恢复会影响lastOpened，现切回接收文件。身份切换清旧意图与弹窗，旧搜索／保存／下载回调隔离；发送时焦点不离开弹窗。完成确认独立限时10秒，失败保留本机副本与可重试收件，不阻塞编辑或后续收件；确认成功刷新当前收件会话。页面可见时每60秒检查，恢复焦点／可见性即检查，已有弹窗／引导期间等待。

**最终本机结果**：202文件／2680项全量vitest通过（新增41项），build通过；前端及新增／存储模块ESLint通过，cloud typecheck通过；存储与发送重点回归24／24，真实workerd195／195（新增4项）；正式wrapper `deploy --dry-run`通过，无部署。Worker原文件的既有any／unused lint问题未借本轮重构，新增代码类型检查通过。正式前端66文件、50个登记静态资源，DEV隔离guard通过；验收主资源`index-BjqMmeev.js`、编辑器`EditorView-w31RIgwo.js`，编辑器CSS保持`EditorView-C8L4W6-B.css`。

**实际浏览器**：真实生产构建＋本机API模拟，两个独立Edge Chromium账号context及390px触屏context，共16组场景通过：两版云保存、数字ID与名字／过期搜索回包、历史发送、发送中Tab焦点、首页离线到达与稍后、未保存取消／保存／放弃、音轨／背景／内嵌音效／两个难度保留、1500ms音频准备中取消、下载故障保护原稿及重试、拒收、收件后显式保存含全部资产且发送者不变、窄屏收件／发送及首页接收跳转编辑器、缓慢确认不阻塞收件箱。页面异常数组为空；全部请求只允许loopback，无生产请求。截图、脚本与原始结果见 `ui-audit/2026-10-12/map-transfer/`。

**用户验收**：2026-10-12展示本机实际截图后，原生弹窗询问发送窗口、收件弹窗与未保存保护是否符合要求，并注明「当前尚未上线」；用户明确回复「符合要求」。界面验收通过，此回答不包含发布授权。

**上线结果**：用户随后通过原生弹窗明确选择「发布地图发送功能」。发布HEAD `3273e0d03288dadfd3c6fc33fdf1cf15554504df`，Worker `88e5d6be-5414-4c0a-bae0-97518e1239a9`／部署 `a38bac11-d00c-4024-9eaa-ef529074acf8` 于 `2026-10-12T12:35:13.891817Z`（北京时间20:35:13）上线、100%流量，15分钟cron保留。正式wrapper与前端／Worker产物guard通过，上传12个变化的正式文件、53个文件已存在；未上传测试素材。迁移0012与运行时ensure仅幂等建表／索引，无旧业务表改写或配额重置，没有手工生产迁移。部署元数据见 `production-deployment.json`。

**发布后核验**：31／31项只读HTTP通过：HTML和全部14个现役JS／CSS哈希与验收包一致，DEV标识为空；编辑器、健康、公开设置与库列表200；匿名收件／玩家查找／受限blob均401 JSON；假登录404，测试素材／探针路径为SPA HTML／404，官方音效仍可用，旧主资源／编辑器JS未继续提供旧代码。证据 `production-before.json`（29项发布前基线）、`production-after.json`与复现脚本 `verify-production.mjs`。实际Edge匿名浏览器25／25项通过：首页与编辑器、新增文件菜单、未登录发送提示、无可发送提交、Esc关闭及modal守卫、正式导入入口、DEV／测试输入不存在；页面错误、控制台警告／错误、失败请求与被拦生产写请求均0。证据 `production-browser.json`、`production-editor.png`、`verify-production-browser.mjs`。浏览器检查未导入测试地图或登录账号。

**持续观察及无响应复核**：发布后检查延续至15分钟边界。`production-monitor.json`记录UTC12:40:30至12:50:18的11轮／44个GET：前10轮40项均返回预期状态，边界末轮4项同时无响应，未取得HTTP错误状态。重新建连接复核首轮仍4项无响应，UTC12:51:29及12:51:39两轮8项全部通过，分别最大411ms／1212ms（`production-recovery.json`）。curl经本机代理健康GET200／0.248秒，直连超时15秒（`production-connectivity.json`）。截至复核结束服务可达；没有定位无响应发生在本机、链路或服务哪一层，不将44项采样记成全通过，也不宣称全观察窗口零异常。只读复核未执行业务写入，脚本 `monitor-production.mjs`／`verify-production-recovery.mjs`。

**边界与回退**：没有生产OAuth登录、两账号发送／接收、上传或云保存测试；本机浏览器API为隔离模拟，后端授权与真实D1／R2行为由SQLite故障回归及真实workerd smoke独立验证。未宣称公网两名真实玩家端到端测试、Safari或移动真机验证，也未读取生产流量错误率或cron执行日志。前版 `6168caa`／Worker `551cf8f0-c84c-4c2d-af2a-e3eab3c7ab05` 的GC不识别新transfer pin；真实发送后回退可能在源文件删除／历史淘汰时破坏待接收资产，旧接口也不提供收发。优先前向修复；若撤回界面，发布兼容Worker并保留新pin与清理逻辑，不能声称直接回退旧Worker无损。

### 2.31 折返滑条尾圈消失位置修复（2026-10-12，已验收上线）

用户反馈编辑模式折返滑条尾部的消失动画像在折返点触发。根因是 `objectRenderer.drawSlider` 将尾圈固定画在路径 progress=1；实际尾节点时间 `endTime` 正确，但偶数段最终返回起点，尾圈及其动画却留在远端。渲染改为 `positionAt(path, slider.spanCount % 2)`，编辑／游玩共用尾位置与球最终落点、节点命中、选中环一致。既有700ms白化渐隐、240ms游玩动画、层级、两层同步、时钟及音效排程保持。

先新增1／2／3／4段×两模式回归，原实现偶数段4项失败；修复后全部通过。同步纠正旧3个测试文件中“2段尾在几何远端”的错误预期，保留原有绘制层级与两层验证。最终 **202文件／2688项、build、`npx eslint src/editor tests/editor`全过**，正式产物guard确认66文件且只复制50个登记资源。后端未改，§2.30的195项smoke及cloud typecheck未重复。

整页刷新后的本机Vite真实Canvas检查40个边界帧全部通过，验证未到点／到点／半程／完全消失／消失后1ms的色层与overlay位置、alpha和缩放。实际生产构建由仅本机3028端口静态服务托管，API为空匿名模拟并拒绝所有写入；通过正式`.osz`入口导入合成静音两段滑条，4.351秒实际截图显示尾圈在左起点渐隐、远端无残圈，25%连续播放经过折返／结束并自然停在音轨末尾，浏览器warn／error为空。连续播放的4.3秒定点等待未命中，不能将上述静态截图称为连续播放定点捕获。无生产请求、登录、云保存、迁移或部署。证据及复现入口：`ui-audit/2026-10-12/slider-tail/VERIFICATION.md`。

用户看过上述实际编辑器截图后，通过原生确认明确回复「符合要求」，随后明确要求「发布」。正式配置dry-run与前端／Worker产物guard通过，发布HEAD `7f947ae`、Worker `f624ae0d-6b41-48e9-926d-c5ee3324160e`、部署 `29016c69-60b2-4309-8695-164a95048baa` 于 `2026-10-12T13:57:38.511813Z`（北京时间21:57:38）上线，100%流量、15分钟cron保留。仅11个变化的正式文件上传；Wrangler显示Read80包括14个目录，实际仍66文件／50登记public，未上传探针或测试包。

发布后33／33项只读HTTP通过：现役全部JS／CSS SHA与验收构建一致、DEV标识为空；健康／首页／编辑器／公开设置正常，匿名地图发送接口401、假登录404，测试谱面／probe／本轮ui-audit资源不提供测试内容，官方音效HEAD正常，旧主包返回SPA。证据 `production-after.json`／`production-deployment.json`。实际IAB线上编辑器DOM与截图已取得，加载`index-B5xkbq-o.js`，编辑区／时间轴／中央标记与正式两种导入正常，DEV菜单／本地测试音频／fixture入口均无，warn／error为空。首次创建／绑定及组合检查有自动化超时，拆分单次调用后取得全部结果；这些不是已取得HTTP错误，原边界保留在`production-browser.json`。截图物件可来自该浏览器此前本机缓存，本轮无生产测试导入／上传、登录、云保存、迁移或业务写入。回退参照为地图发送版`88e5d6be-5414-4c0a-bae0-97518e1239a9`，保持新pin保护；前向修复优先。本轮未执行15分钟完整监控窗口或重复本机全量测试。

### 2.32 hitsoundbox.com 域名绑定与旧域登录兼容（2026-10-12，已上线并完成真实登录）

用户明确要求绑定 `hitsoundbox.com`。阿里云NS已改为 `amir.ns.cloudflare.com`／`aspen.ns.cloudflare.com`；Cloudflare Zone `f766e88994f30144522537e7e7a4d677` Active，根域Custom Domain `c28603682d60041985c8f092bb5c2eda388d3d6e` 接现有 `osu-sound-library` Worker。绑定后新域首页／health和旧域health均200。正式配置登记根域route并保留workers_dev、既有D1/R2及15分钟cron，不迁移业务数据。

**OAuth配套**：正式Worker、osu!后台应用70202、Vercel Production中继的回调均已统一为 `https://hitsoundbox.com/api/auth/osu/callback`。中继变量PATCH后从原部署重新部署，生成 `dpl_BXGwx7jn7RkkvWy1ktCBuUjo5gyu`，状态READY、aliasAssigned=true，生产别名 `relay-vercel-alpha.vercel.app`／`relay-vercel-hatsune.vercel.app`。项目外本机备用relay.env仅修改非密钥回调；未据此宣称备用中继已重启。Worker只发送code，中继从自身环境读取redirect_uri，因此三处同步是必要条件。

**旧域入口修正与本机验证**：`apiAuthOsu` 在请求origin不等于已配置回调origin时先302到后者的 `/api/auth/osu`，仅携带 `safeNextPath` 验证后的next，不在旧域生成或写入Cookie；同源行为保持。没有全站跳转，也不信任客户端Host／转发头。新增21项测试，原实现19失败／2通过，修复后三个鉴权／隔离文件75项通过。本机最终 **203文件／2709项**、build、`src/editor`／`tests/editor`／新增authOrigin测试ESLint、cloud typecheck、**195／195真实workerd smoke**、正式wrapper dry-run全过。构建66文件／50登记public；前端没有更新资产，保持原布局和开发内容隔离。首次沙箱测试realpath EPERM后以获准执行的同一测试取得结果，未读取真实密钥。

**正式发布**：实现 `2b139c3` 已push既有Private origin/master。Worker `b2b64d6a-b8da-4d0d-8508-44a1131a0e01`／部署 `2af75c84-6d86-4e02-b81a-7ead626111fa` 于 `2026-10-12T15:25:14.732632Z`（北京时间23:25:14）上线、100%流量，`*/15 * * * *`、新域custom route与workers_dev保留。

**生产HTTP**：`ui-audit/2026-10-12/domain-binding/verify-http.ps1` 与 `production-http.json` 记录30／30项通过：新旧首页／编辑器／health、公开API、mock404、旧域302且不设置Cookie、非法next、新域302的回调与Secure Cookie、14个JS／CSS及正式音频哈希、probe路径返回SPA。没有以测试文件替换生产资源。

**真实浏览器登录**：IAB实际渲染新域首页与编辑器；新域 `/api/auth/osu?next=/editor` 自动经已授权osu!返回 `https://hitsoundbox.com/editor`，再回首页显示 `[Hatsune Miku]` 账号按钮，确认真实登录与回原页面完成。尝试顶层导航 `/api/me` 被浏览器 `ERR_BLOCKED_BY_CLIENT` 阻挡，不宣称直接读取了该接口的已登录JSON。一次工具操作60秒超时恢复后成功，不能据此认定网站故障。最终截图 `production-home.jpg` 为关闭教程后的实际首页，顶栏账号可见；`browser-result.json` 已保存，`warningsAndErrors: []`，控制台warn／error为空。

**边界与回退**：旧域既有session仍有效、新域须重新登录，两域登出各自删除当前会话。旧域IndexedDB工程与localStorage布局／快捷键／链接历史不自动跨域，旧 `/editor` 保留供恢复／导出；从旧域点登录后进入新域编辑器，不会将原本机工程带过去。云端业务复用既有D1/R2。本轮未导入测试素材、云保存或迁移，OAuth正常建立会话，不将本轮概括为完全没有生产业务写入。回退需同步Worker／osu!／Vercel三处回调；前版Worker `f624ae0d-6b41-48e9-926d-c5ee3324160e` 仅作为协调回退参照，不能退至缺少地图发送pin保护的6168caa及更早版本。未做国内多地拨测，不宣称所有地区连通。

### 2.33 个人资料准确率百分比（2026-10-12，已验收上线）

用户截图显示准确率 `0.99%`，要求按 `xx.xx%` 展示。核对 [osu! UserStatistics 官方文档](https://osu.ppy.sh/docs/index.html#userstatistics)：`accuracy` 是 0～1 比率，弃用的 `hit_accuracy` 才是百分数。直连、两个中继及历史登录代码均直接保留 `statistics.accuracy`，问题为两个主页漏乘100。

- `formatAccuracy` 统一按 `(accuracy * 100).toFixed(2)` 输出，个人主页与公开主页共用；类型补充单位说明。保留源数据精度，`null`／缺字段继续不显示卡片，0与1分别为 `0.00%`／`100.00%`，真实不足1%同样正确。不改存储、中继或后端业务。
- 新增8项回归：旧算法5项失败，再修正全绿。两个错误OAuth测试桩由98.12／98.7改为0.9812／0.987；纯函数及真实workerd回调→D1→`/api/me`链路断言原始比率透传。全量204文件／2717项、build、编辑器和受影响文件ESLint、195／195workerd smoke全通过；独立只读复审通过。
- 本机正式构建在独立无头Edge完成18组检查：本人 `/me`、本人公开地址别名、另一账号公开页 × 常规小数／99%／0／1／不足1%／缺值；实际组件通过“粉丝”卡片区别确认。示例0.987654显示 `98.77%`，截图在 `ui-audit/2026-10-12/profile-accuracy/`，`result.json` 的控制台警告／错误及页面异常为空。全部API为本机模拟、只允许GET，外站请求拒绝；未访问生产数据或发布，截图数值为测试示例。
- Vitest／Vite／workerd首次在沙箱被Windows路径解析权限拒绝；以相同命令在本机完整权限下重跑通过，不记作产品故障。验证使用4179端口，预览服务及浏览器结束已关闭。
- 实现提交 `dcdd13c`。用户看过实际页面截图后在原生弹窗回复「符合要求」，随后明确要求「发布到线上」。

**发布与线上核验**：HEAD `c4bde17`先备份到已核实Private的origin/master。正式wrapper dry-run、66文件／50正式public检查及Worker DEV guard通过，沿用本轮已验收的同一前端产物；Worker `231733d6-84f4-4875-aab9-f4cddc7801ec`于 `2026-10-12T15:57:13.451Z`（北京时间23:57:13）切至100%流量，根域custom domain、workers_dev及15分钟cron保留。无配置或迁移变化。

`production-http.json`记录30项通过：新旧首页／编辑器／health、公开API、mock404、登录域名及next、14个JS／CSS和正式音频哈希、测试探针路径只返回SPA。`production-profile.png`为真实线上截图；匿名浏览器从 `/api/users/3045895`取得原始准确率0.994054，公开主页实际显示 `99.41%`，并确认新主资源、公开页及共用格式模块已加载。另核对首页与 `/me`匿名门禁；未做生产OAuth登录、本人已登录页面、上传、云保存或迁移，生产写请求为0。

浏览器首轮严格控制台检查遇到3条 `static.cloudflareinsights.com/beacon.min.js`被现有CSP拦截的消息，记录保留于 `production-browser-first-run.json`，不宣称首轮完全通过。复核保留并单列同样3条外部统计脚本消息，功能检查通过、其他控制台／页面异常为空（`production-browser.json`：functionalChecksPassed=true、consoleClean=false）。本次未放宽CSP或改动Cloudflare统计设置。可回退至上一 `b2b64d6a-b8da-4d0d-8508-44a1131a0e01`，但会恢复旧百分比显示；不得退至缺少地图发送pin保护的旧Worker。

### 2.34 DeepSec检查后安全修复与发布（2026-10-13，已授权上线）

用户在检查结果后明确要求「修复漏洞并上线」。实现 `d2055a8` 已备份Private origin/master；Worker `85b56d7f-ebc8-46b4-a451-b82e7bdca40f` 于 `2026-10-12T16:30:26.841Z`（北京时间10月13日00:30:26）部署，Wrangler确认100%流量，新旧域及15分钟cron保留。无数据库迁移。

- 正式域Cloudflare边缘Always Use HTTPS已开启，5条HTTP路径（含GET首页、编辑器/query、API、静态路径、登录入口）均301至同主机HTTPS并保留路径与查询。共享HSTS30日覆盖静态_headers、Worker和旧缓存HIT，不加includeSubDomains/preload；CSP sandbox和本机HTTP开发保留。
- 云地图保存／发送／恢复／接收共用引用与展开预算：清单8MiB、展开资源1GiB、累计JSON100MiB、5000引用、1000唯一blob／难度元数据项、200万累计JSON节点、每份JSON200万结构token及64层括号深度。单blob50MiB不变，账号容量机制不变；缺兄弟缓存、同SHA多用途、重复音效名、raw难度兼容。后端验证在unchanged前；下载校验授权和哈希，逐难度解析前核总量；取消与写入失败保留原图。
- 独立调查后实现，一轮独立复审指出打包与恢复预算不对称。已把全部实际难度节点及最终JSON文本预检前移到打包，新增正常保存-恢复控制与拒绝回归，防止先保存成功、清本机后才发现不能恢复。
- 原审计的64个孤立重复难度引用修复后在读取难度前拒绝；有效难度集的599次引用共用约200KiB raw文件时，恢复／接收均在难度text解析前拒绝展开超额。后端大小元数据模拟验证资源重复展开、未列引用、旧invalid记录与unchanged路径；未分配巨量展开对象或对生产投放异常地图。
- 最终206文件／2746项vitest、build（66文件／50正式public）、受影响ESLint、前后端类型检查、196／196真实隔离workerd smoke及正式dry-run通过。首次Windows沙箱EPERM获审批后重跑通过，不记作产品故障。
- 生产64／64项只读HTTP、全部现役JS／CSS哈希、新旧域兼容、匿名门禁和mock404通过。首轮仅/api/me状态断言错误（预期401，实际与源码契约为200 user:null），首轮62通过／1失败原始证据保留；修正并增加user:null断言后全过。
- 真实IAB首页及编辑器入口正常，既有登录会话保留，正式音效库、菜单、导入入口和教程正常，warn/error为空。本轮未执行生产OAuth、测试导入、上传、发送／接收、云保存或迁移；双账号转交与异常拒绝由隔离workerd／单测覆盖。

证据由Codex Security保存，完整报告：[verification.md](C:/Users/<user>/.codex/state/plugins/codex-security/scans/osu-sound-library/artifacts-6b1a9651b85e8e2839e5815091e5950ddc06a8fc63eda57a7afae6d31f862a8d/artifacts/security-fix-2026-10-13/verification.md)。同目录含原始测试／构建／部署日志、生产检查脚本、首轮及最终HTTP JSON、边缘开关记录。原扫描证据保留 `security-audit/2026-10-12/`。超新安全计算上限的旧包会明确拒绝加载／转交，不删除原云数据。回退须保留地图发送pin／GC；HSTS生效期应保留有效HTTPS证书，边缘跳转设置不随Worker版本回退。

### 2.35 停用旧workers.dev域及版本预览（2026-10-13，已按用户要求上线）

用户明确要求「关闭旧域名的使用」，覆盖历史保留旧域安排。配置提交 `9d3f22b` 将 `workers_dev` 与 `preview_urls` 显式设false，自定义域 `hitsoundbox.com`、静态直托管、D1/R2及15分钟cron保留。无应用源码／前端资源变化，部署输出确认没有更新资产。Worker `b837611d-9315-4f63-b7cf-10b28c7e6cdf` 于 `2026-10-12T16:42:17.620Z`（北京时间10月13日00:42:17）承接100%流量。

3文件／29项既有配置、开发隔离和鉴权测试通过，正式wrapper dry-run及产物guard通过；未因两行域配置重跑上一轮全部业务测试。Cloudflare只读API确认 `enabled=false`、`previews_enabled=false`。13项生产只读检查全过：旧域首页、editor、health、登录、现役主JS及上一版本URL均404；新域首页／编辑器／health／主JS200，HTML与主JS字节匹配，匿名saves401、OAuth302到osu!且回调仍为新域，HTTP301和HSTS正常。

旧域 `/editor` 恢复入口同步关闭，旧域IndexedDB／localStorage不自动迁往新域，未删除或迁移其数据。未完成真实OAuth回调、生产上传／云保存或数据库迁移。证据：`ui-audit/2026-10-13/old-domain-disable/` 下VERIFICATION.md、focused-tests.log、dry-run.log、deploy.log、deployments.log、subdomain-state.json、production-http.json。

### 2.36 首页／个人主页设计落地（2026-10-13，已验收上线）

用户已验收首页与个人主页设计，最新明确要求编辑器保持原样、两主页保留实际功能和交互并落地上线。首页采用独立推荐卡与常显官网／下载／编辑器动作；个人页采用资料头、侧栏与横向推荐卡，保留简介常驻保存、推荐两步表单、收藏／关注、库管理和个人页抽屉。新增样式限定两主页，`src/editor/`、后端、public 及部署配置无修改；帮助／引导同步新控件位置，个人页引导锚点聚焦音效库区域。

Figma 上下文与截图调用受 Starter MCP 额度限制，依据已验收本机设计源和截图实现。独立复审修复全站搜索选中结果后返回目录、小屏面包屑及个人页引导定位问题；最终审查范围内无剩余阻断。

本机全量206文件／2752项通过，最终文案与锚点调整后56项帮助／引导／准确率专项通过，受影响ESLint与TypeScript／Vite正式构建通过。正式产物guard确认67文件／50个登记public资源；正式Worker wrapper dry-run通过，保留旧域禁用、正式域和15分钟cron。后端未改，未重跑全量workerd。最初沙箱Vite realpath EPERM未运行测试，提升至本机执行后通过；首次全量有2项旧文案／首按钮定位断言失败，更新为新文案和明确“加载更多”选择器后分页80→85→切目录80语义通过，原始失败不算通过。

本机正式构建浏览器16项通过：简介保存后重新载入、推荐语原位编辑、两步推荐提交、库编辑入口、键盘搜索导航、试听互斥、收藏、本人公开别名／他人只读、关注、匿名门禁及390px触控模拟。触控实际命中coarse媒体条件，两主页无横向溢出，个人页抽屉和首页常显工具栏均在视口内；测试后已关闭触控模拟并恢复视口。最终控制台warn/error为空。简介瞬态toast的首个断言因提示消失而失败，原结果保留；改以保存后reload的持久值复验通过。旧mock服务退出日志未保存，重启后日志只记录实际存在的收藏／播放／简介／关注请求，不补造早期写入日志。真实外站下载、生产OAuth／写操作和手机真机未测试。

编辑器以同一本机模拟API对照旧正式包，1440×900、1366×768及1366视图菜单共307节点／93按钮的文字、位置、尺寸、字体、颜色、边框、padding、display零差异；1366两张截图逐字节相同，1440截图字节不同，不宣称三场景像素全部一致。详细证据见 `EDITOR_REGRESSION.md`。

用户看过实际运行截图后明确回复「符合要求」。实现 `7f196d9` 已备份Private origin/master，Worker `228c746d-dbcd-4071-8855-84de75cfc468` 于 `2026-10-12T23:44:32.999Z`（北京时间10月13日07:44:32）部署并承接100%流量；正式域、旧域禁用及15分钟cron保留。29项生产只读HTTP／资源哈希检查全过，15项JS/CSS与验收包一致，测试服务路径仍返回SPA而非测试源码，假登录和旧域404；没有数据库迁移或生产业务写入。

发布后IAB能列出正式首页标签，但创建／绑定标签及DOM读取共4次超时，未取得可靠的线上运行截图和控制台；不能把这部分算作浏览器通过，也没有HTTP证据表明网站故障。本机浏览器验收和生产字节检查已完成。回退参照本轮前 `b837611d-9315-4f63-b7cf-10b28c7e6cdf`，不得退到不识别地图发送pin或旧云清单预算的Worker。

证据目录：`ui-audit/2026-10-13/site-redesign-implementation/`，含PLAN、CODE_REVIEW、BROWSER_VALIDATION、EDITOR_REGRESSION、实际截图、测试／构建／dry-run／发布日志、最终构建哈希清单和production-http.json。

### 2.37 编辑器音效库同步首页文件树（2026-10-13，已验收上线）

用户追加要求同步编辑器音效库的文件树交互与美术，覆盖此前仅此面板内部保持原样的要求。默认全部收起，头像／用户资料卡、Folder图标、14px缩进、粉色选中条与首页一致；保留父级只展开、叶子选择／取消。Enter／Space消费后阻冒泡，面板Tab保留原生焦点；收起父级重置后代展开，保留当前音效选择。失败分支显式重试，只重拉缺失库，在途去重及代际守卫防止旧会话失败覆盖新状态。

改动限定 `SoundLibraryPanel.tsx`／作用域CSS及对应组件测试。原48px虚拟条目、试听、拖拽payload、重绑、绑定计数、搜索和停靠／浮窗保持；没有后端、生产配置或正式public变更。206文件／2769项全量、相关7文件／84项专项、受影响ESLint、TypeScript／Vite与生产资源guard（67文件／50正式public）通过。新增17项组件测试覆盖键盘、重复按键、收起、头像、重试／会话竞态、拖拽／试听／重绑。独立只读复审未发现可坐实回归。

本机正式构建使用loopback内存API，15项实际浏览器检查通过；1411×1244默认窗口、1366×900桌面及678px宽浮窗核验，宽浮窗呈左右双栏且保留目录。实际Tab由Bell移至Clap，头像点击不折叠用户，资料卡提供原主页入口；官方音效试听按钮可用。音效库外82个标记节点／Canvas／header的位置、尺寸、背景、字体大小与基线逐项一致。完整地图拖入／缺失重绑流程、触控与手机真机未在本轮浏览器执行，不以组件测试冒充。

Windows沙箱Vite路径读取EPERM后正常提权重跑通过；初始沙箱服务器端口不可达导致基线CSS预加载失败，重启loopback服务后成功，旧错误保留。新版8814无warn/error。浏览器视口设置调用意外耗时421秒后返回成功，后续DOM与操作恢复，不能算页面失败；结束已恢复原视口和停靠布局。截图与详细证据：`ui-audit/2026-10-13/editor-library-sync/VERIFICATION.md`。

用户看过实际运行截图后明确回复「符合要求，发布到线上」。本轮沿用已验收的同一构建，正式Wrangler dry-run／产物guard再通过，Private仓库核验后备份实现 `d31d8f9`。Worker `ff0e6445-4daf-47b1-8da1-f6db7bcf55c8` 于 `2026-10-13T00:16:41.318Z`（北京时间08:16:41）上线，部署列表确认100%流量；正式域、旧域关闭、15分钟cron保留。29项生产只读HTTP全过，首页／个人页／编辑器HTML引用新主资源，15个JS/CSS与验收包SHA-256一致；假登录及旧域404，测试服务路径返回SPA而非源码。

线上IAB创建／绑定标签、DOM、备用点击和保存截图共5次工具超时；改用已列出标签的截图接口曾成功显示新版官方头像／Lasse头像／默认收起与首次引导，但再次归档截图超时，最终没有可归档的线上截图、可靠交互结果或控制台读数。不能冒称线上浏览器检查全通过；截图成功时页面已渲染，不把工具超时等同网站故障。没有生产OAuth、测试导入／上传、云保存或迁移。发布前可回退版本为 `228c746d-dbcd-4071-8855-84de75cfc468`，不能退到缺少地图发送pin及云清单预算的旧Worker。发布与HTTP证据见同目录 `RELEASE.md`、`production-http.json`、`release-assets.json`。

### 2.38 编辑器音效库试听互斥（2026-10-13，已验收上线）

用户要求音效库同时只能试听一个音频。实际本机生产页复现两个5秒样本同时发声，根因是每次异步加载完成无条件创建source，未停止旧声或判定请求代次。现直放URL入口互斥，覆盖库目录、搜索、谱面音效组和拖入浮窗；正常谱面音轨、分层和循环音不变。

停止指定source保留10ms防爆音淡出，新试听等到真正静音后起播；未来voice立即取消，避免快速三连点或暂停／seek导致被取消声音短响；WeakMap保存已被声道上限淘汰声音的停止边界。离页清理同时取消在途加载，StrictMode实例可复用。

- 新增16项回归，首批14项在旧实现全失败、原36项全过；最终206文件／2785项、受影响ESLint、build及正式资源guard（67文件／50正式public）全过。独立只读复审发现的暂停与淘汰边界均修复并覆盖。
- 实际本机8次试听（连续切换、同条目、跨目录、搜索返回目录）原生Web Audio有效播放区间无重叠；最终构建再验证3次连续试听与离页停止，全部source有stop、编辑器确认卸载。warn/error为空，截图`after.png`。
- 证据：`ui-audit/2026-10-13/editor-exclusive-audition/VERIFICATION.md`、`browser-timing.json`、`final-browser-timing.json`、`browser-console.json`。音频行为以真实start/stop时序判断，不以静态截图证明。
- 本机API与5秒合成音频隔离，观测探针已移除；没有生产OAuth、上传、云保存或迁移。未重跑完整谱面导入／触屏／转盘独立循环试听；正常多声部保护有单测覆盖。
- 用户明确回复「符合要求，发布到线上」后，实现`03ac1ef`备份至Private origin/master；正式dry-run通过，Worker `39c06d1b-c6ad-4f5f-a479-f52730cc8ddb` 于2026-10-13T01:21:54.423Z／北京时间09:21:54上线、100%流量。29项只读HTTP全过，15个现役JS/CSS与验收构建SHA-256一致。旧域／预览禁用、cron、D1/R2及全部后端保护保留。
- 生产浏览器创建调用36.7秒超时，恢复后成功绑定标签，但截图保存又20秒超时；本轮未获得生产截图、试听时序或控制台，不宣称生产浏览器全过。原始限制见同目录RELEASE.md，HTTP结果production-http.json，资源清单release-assets.json。本机8814服务器已停。兼容回退参照ff0e6445（会恢复试听重叠），不能退到不识别地图发送pin／安全预算的旧版。未做15分钟指标监测。

### 2.39 收藏操作与独立收藏谱面（2026-10-13，已验收上线）

用户要求收藏的音效可以预览／删除／下载，收藏谱面像个人中心推荐谱面一样独立列出。音效侧栏增加直接试听／暂停、下载、取消收藏与原目录跳转；音效库也可取消。主栏独立“收藏谱面”，复用已有 profile 卡片、官网／试听／爱心与右侧下载／编辑器抽屉；推荐仍独立管理。失效音效保留取消入口、禁用不可用操作，取消失败保留条目，加载失败显式重试；帮助和引导同步。

- 新增6个测试文件及58项回归，含收藏映射、hook请求／身份隔离、FavoriteButton回滚／确认／快速点击、API合并／revision、真实SQLite可见性／失效取消／快照事务／官方旧路径去重，以及beatmapPreview迟到拒绝。原SoundCard补收藏复用和官方入口／静态下载保护，备份测试桩同步新表。最终 **212文件／2843项全部通过**，正式build（67文件、50正式public）、受影响前端与新增模块／测试ESLint、cloud typecheck、真实本机workerd **196／196通过**。
- 前几轮发现并修正：新增API测试复用同一Response造成Body已读取、备份夹具未提供runtime schema能力、官方音效识别库后误走社区下载。一次全量并发性能计时增量43.9ms／全量30.0ms失败；单独复测及最终全量通过，未改性能实现。沙箱Node realpath EPERM经批准运行本机检查后解除，没有改构建设置。失败记录与边界保留在本轮VERIFICATION.md。
- 谱面收藏拥有独立服务器元数据快照；删除推荐前保全旧收藏，校验后并发删源也原子保存已读取元数据，推荐语与推荐人不复制。新0013仅建表／索引，运行时幂等准备；备份／恢复包含新表。旧来源已丢且未有快照时回退官方封面／预览／链接，标题／难度不编造。
- 列表不逐卡请求osu；同类型列表及同目标POST在途合并，写入／换身份作废旧读取，换号或同账号权限变化重新读取。官方裸路径与规范路径只展示一次，取消一次原子清两种旧收藏；新收藏规范化。试听继续懒加载、顶栏音量、全站互斥、卸载停止。
- 本机真实浏览器验证和截图见 `ui-audit/2026-10-13/favorites/`。API、音频、封面和下载镜像响应均为隔离loopback验收数据；没有生产OAuth、真实业务写入、上传／云保存／迁移。用户后续明确授权“现在发布到线上”，发布HEAD f5f068d备份Private origin/master；正式dry-run通过，Worker 40a24f67-40c4-4bca-b230-dadf9ce06805于北京时间15:51:20部署、100%流量。39项生产只读HTTP与15个JS/CSS哈希通过，旧域禁用／cron保留。实际本人页DOM读取新收藏音效操作与独立谱面卡，截图／后续操作超时，未取得生产截图／控制台；没有测试收藏增删／上传／云保存／手工迁移，正常读取会自动建表与元数据回填。详细证据、初轮错误断言保留及快照回退边界见本目录RELEASE.md和production-browser.json。

### 2.40 所有引导支持任意点击前进（2026-10-13，已验收上线）

用户要求所有引导可以点击任意地方进入下一步，同时保留下一步按钮。首页／本人主页／编辑器共用引导根层接收点击，SVG遮罩不抢命中；遮罩、高亮区域、标题／说明／进度／键帽均可前进，末步点击完成。按钮及其内部图标保持下一／上一／跳过／关闭各自语义，不二次前进；关闭期间继续隔离背景且仅回调一次。加入简短提示，既有步骤、演示、键盘、身份与完成标记版本保持。

- 新增14项回归，专项25／25；最终全量 **212文件／2857项通过**。正式 `npm run build` 与67文件／50正式public产物guard通过，受影响组件／测试ESLint通过；后端未修改，本轮不重跑cloud typecheck或workerd smoke。
- 本机实际正式构建使用隔离loopback模拟API，**38组浏览器检查通过**：三页全部步骤、遮罩／标题／说明／进度／快捷键对照／高亮目标点击、按钮内部SVG单步、禁用上一步、末步完成、完成标记、演示恢复与390px触屏。点击未传至背景／document冒泡监听；目录内容及输入草稿保留。最终页面异常与控制台warn/error均为空，API日志没有业务写入。
- 首轮沙箱内Vite realpath EPERM及浏览器启动／本机连接限制，经批准在限制外运行同一本机检查后通过，未改构建配置。首次严格浏览器检查发现复用收藏测试服务器缺少个人页两个封面GET响应；记录保留，脚本补相同本机SVG响应后最终通过，未修改产品封面代码或隐藏错误。
- 本机证据与实际截图在 `ui-audit/2026-10-13/tutorial-click-anywhere/`，说明见 `VERIFICATION.md`。用户看过实际截图后明确回复“符合要求，发布到线上”，实现／发布HEAD `92a7b0e`备份既有Private origin/master；正式dry-run与前后端产物guard通过，Worker `897e6d9e-dc9a-4050-a49e-45d1fc7faab1`于北京时间17:09:24上线、100%流量，上传11个变更资产，旧域／预览禁用与15分钟cron保持。
- 生产39／39只读HTTP与15个JS/CSS SHA256通过，新引导提示确认进入线上入口；首轮沙箱代理连接被阻止，status:null证据保留，同命令限制外重跑通过。实际线上全新匿名Edge完成15组检查：编辑器9步任意点击、原按钮内部SVG、上一／末步、背景隔离、演示与刷新完成标记、首页渲染，生产截图已保存。已有3条Cloudflare统计脚本CSP拦截消息，初轮严格断言失败保留；按准确消息单列后无其他控制台／页面／失败请求异常，不称控制台完全干净。未改CSP、无生产OAuth／业务API写入／导入上传／云保存／手工迁移；线上本人页教程未做登录实测。发布与回退边界见本轮 `RELEASE.md`。

### 2.41 右键音效优化与序号隔离（2026-10-13，已验收上线）

- 用户验收：实现提交`e4a8e3b`；用户看过实际截图及验证结果后，通过原生验收弹窗回复「符合要求」，随后在发布授权弹窗选择「现在发布到线上」。

- 用户要求：右键功能开启时 SampleSet／Additions 与 Whistle／Finish／Clap 开关试听；首次右键覆盖、再次右键恢复原音效，重复框选同样适用。用户随后选择实际播放也取消借用序号1，进一步明确各序号独立、缺项默认、绿线切组持续生效。
- 实现：`QuickHitsoundToggle` 以物件本体／滑条节点分别保存原flags／banks，重复单击／重叠框选逐项覆盖或恢复，整批一步撤销；恢复记录随undo／redo回放，外部修改建立新基线，换谱面清空。音量、序号、文件引用不回退。面板与快捷键修改后试听更新组合，首个选中目标／聚焦节点作代表；新组合与单文件试听互斥、组内同时起播、乱序和离页取消，正常排程时序不改。
- 谱面音效组删除回退显示、空位“—”；序号≥2仅查自身文件，缺失／不可用直接默认，绝不查询序号1／无编号通用文件。序号0／1原规则、控制点继承、物件显式序号、文件命名及导入导出保持。21种bank/name隔离与真正事件表→resolver绿线1→2持续→3持续→2回归通过。帮助与引导已同步，不增加引导步骤。
- 关联补漏：滑条循环原固定index0，谱面音效组中的sliderslideN／sliderwhistleN不能生效。现读取本体样本点的控制点序号，预取、实际起播及身子预览一致；序号变化换文件，滑条行尾序号／绑定不读，转盘循环策略保持。新增4项回归中旧实现3项失败，修正后通过，原循环时序／淡出回归保持。
- 新增52项回归；跨序号旧算法先出现9项失败，修正后通过。最终全量 **213文件／2909项通过**，受影响21文件ESLint通过，`npm run build` 及67文件／50正式public隔离guard通过，资源为 `index-CfaNQ0pM.js`／`EditorView-Dosfxxxe.js`。日志在 `ui-audit/2026-10-13/quick-hitsound/`。
- 第一轮沙箱测试和构建因Windows realpath EPERM未能收集测试／转换入口；正常本机环境重跑通过。此环境失败不计作业务回归。浏览器环境失败、脚本断言修订和最终结果分别留档，以同目录最终验证报告为准。
- 最终真实本机Edge **14组通过**，实际导出确认重复单击／重叠框选与撤销重做的flags／banks／Auto、序号与音量；原生音频记录确认控件／快捷键试听、乱序取消、组内同刻起播、文件互斥、index2缺项默认、绿线切组，以及滑条序号3自定义音在预览与正常循环中一致。页面error和console warning/error均0。截图`controls-desktop.png`／`toggle-desktop.png`／`help-desktop.png`及完整边界见本轮VERIFICATION.md；均为本机合成素材，不是生产实测。验收服务器已停。
- 已发布：HEAD `3b1ad87`备份至既有Private origin/master，正式dry-run通过；Worker `291a6afb-791c-438f-b6e4-c20cbcc6533b`／部署`2bb0e01b-c61e-439d-a3d1-51432bcfbf59`于2026-10-13北京时间18:17:45上线，100%流量。39项生产GET／HEAD只读检查与15个JS／CSS SHA256一致性全部通过，现役资源与验收dist相同。首轮dry-run因root工作目录导致找不到自定义构建脚本而停止，从规定cloud目录重跑通过；失败日志保留，期间未上传。
- 真实匿名生产Edge **12组首轮通过**：新资源、首次引导、开关右键功能时控件试听、两种bank及三个附加开关、空组默认文案、帮助与离页停止均通过；21次原生音频start及27条真实请求有记录。页面异常0、业务API写入0，1条既有统计脚本CSP拦截单列，无其他控制台问题，不能称完全干净。截图`production-editor.png`／`production-help.png`和production-browser.json已保存。未导入测试素材；重复右键／绿线与自定义序号场景仍以本机14组和产物哈希匹配为据。
- 后端、正式配置与依赖没有变更，未重跑无变化的cloud typecheck／workerd smoke；无生产业务写入／迁移。旧域关闭、cron及地图发送pin保护未改。完整发布记录与实际浏览器结果见本轮RELEASE.md。

### 2.42 转盘与滑条身子跨绿线音量（2026-10-13，已授权上线）

实现 `c20025e`；以下为实现阶段本机证据，后续用户要求发布，两项修复已一并上线，发布事实见§2.44。

用户要求转盘中途绿线只改变后续音量，并检查滑条身子。根因：转盘循环整段固定取尾部控制点，滑条循环整段固定取起点控制点。现为起点音量加物件内的控制点音量时间线，严格在实际控制点时刻改变；slide／whistle同步，转盘显式音量优先与滑条行尾音量忽略保持。音量与启停包络拆为两个Gain，绿线变化不重启source，也不覆盖转盘淡入／淡出；１秒转盘试听同步。

**单元／集成**：新增25项回归，覆盖多条绿线、起点后1ms／恰在终点、同刻红绿线、红线音量、最低5%、显式转盘音量、滑条双层、0.5／1／2倍速、seek／暂停、播放中修改／删除时间线、迟解码／在途重建、已过终点不补播、voice上限不震荡与区间重进、试听范围、0音量、未来自动化、包络截断／取消。旧实现首批循环测试16项失败（含纠正旧错误断言），底层新增首批4项失败；失败记录保留。修复后213文件／2934项全量通过，完整编辑器ESLint、正式build与67文件产物guard通过。Windows沙箱首次Vitest被realpath EPERM阻止，允许本机执行后获得上述真实结果。

**真实音频补漏**：OfflineAudioContext实测发现native `cancelAndHoldAtTime(2)` 不足以为后续线性淡出提供起点，导致0.5s淡入完成后提前衰减；0.6s输出0.060285而期望0.064，失败原件保留。现显式在2s设置包络值，再开始240ms淡出；新增断言先红后绿，最终重跑三门槛仍为2934项／完整ESLint／build全部通过。底层首批红测及锚点红测见本轮工具执行记录，循环首批16项失败另存 `slideLoop-red.log`。

**最终本机浏览器**：真实Edge的9组OfflineAudioContext输出验证及5组正式编辑器检查全过。实际导入合成osz，100%／75%连续播放中转盘40→80→30、滑条slide／whistle同步30→70→20，三条目标循环均各起播一次；约3秒seek后从80%起播，离页停止。真实输出验证150%时间换算、绿线两侧seek、实际模型改线重建后旧计划取消，以及300ms淡入／240ms淡出。页面错误、控制台warn/error和被阻止的远程请求均0；截图 `editor-spinner.png` 已查看。首次沙箱、服务运行域、标题／不存在的150%按钮／变速辅助loop计数的探针失败均保留并单独解释，不归为业务失败。未做人耳听感评价、其他浏览器、生产或正式UI改线／撤销操作验证；详见 `VERIFICATION.md`。本机验收服务器已停止。

**证据**：`ui-audit/2026-10-13/loop-volume/` 内保留 red／targeted／vitest／build／eslint日志、真实浏览器脚本及结果。该阶段正式产物为 `index-Bxq59sW-.js`／`EditorView-BRqxMOGw.js`；测试工件位于审计目录，不进入public／dist。实现阶段不涉及后端或配置，无生产业务写入或迁移；后续联合发布产物与结果见§2.44。

### 2.43 中央时间线重叠处快速加删线（2026-10-13，已验收上线）

**用户验收**：实现提交 `1f53929`。用户看过实际运行的中央添加与删除入口截图后，通过原生弹窗明确回复「符合要求」，随后明确要求「发布」。以下本机验收证据保留，联合发布结果见§2.44。

用户要求节奏细分线与当前时间线重叠处悬浮也显示「＋／－」，且不影响拖动。根因是 `updateQuickAdd` 排除了中央抓取区，现仅移除此条件；中央拖动、光标与抓取范围不改，红绿线标签／短引线仍优先打开设置。按钮保持时间轴外位置与原150ms停留／离开宽限，帮助已同步。

**回归**：旧实现12项失败、20项通过，证明中央＋／－与拖动组合场景被阻断；修复后时间轴与快速加线专项51项通过，随后补1项中央短引线优先级回归。最终213文件／2946项全量、完整编辑器ESLint、正式build及67文件产物guard通过。覆盖中央及±6px抓取边界、单红／单绿／同刻双线删除目标、按住和拖中隐藏、875ms跳转／视口同步、松手恢复、无候选／播放／跳转动画隐藏，以及标签道以下的短引线点击设置优先。

**真实本机浏览器**：隔离Edge9组首轮全部通过，正式导入4份合成osz并导出osu核验：中央实际添加红／绿线、单红／单绿删除、共时红绿独立删除、撤销／重做均正确。中央拖动从1.999秒到2.344秒，中央标记位置／宽度保持，拖中按钮隐藏；播放中拖动暂停，松手恢复播放。页面错误、控制台warn/error、远程请求与业务API写入均0。实际截图 `central-add.png`／`central-both.png` 已查看，服务器已停止；未验证其他浏览器或生产。

**证据与边界**：`ui-audit/2026-10-13/timeline-overlap/` 保存红绿回归日志、全量／构建／ESLint日志、浏览器脚本与结果、导出及截图，详见 `VERIFICATION.md`。正式产物为 `index-D4nhBMQa.js`／`EditorView-Cz_gTqhD.js`。测试素材只在本机审计目录，不进入public或dist；无后端／配置变更、生产业务写入或迁移。本轮及§2.42循环音量修复已联合发布，见§2.44。

### 2.44 循环音量与中央线快捷入口联合发布（2026-10-13）

用户在确认中央线截图「符合要求」后明确要求「发布」。主目录同时存在另一书签任务的未提交改动，因此从 `1d2eb1a0aed0d2a1ddd029dc8efd2f528133c865` 建立独立工作树，只发布本轮两项已完成修复；后端、部署配置、依赖及构建脚本与上一线上 `3b1ad87` 相同。发布HEAD已核实备份到Private origin/master。

发布工作树 **213文件／2946项**、完整编辑器ESLint、正式构建／67文件资源guard及wrapper dry-run通过。首次全量有2项失败，均因 `core.autocrlf=true` 将 `full-coverage.osu` 夹具检出为CRLF；证明仅换行差异后还原该固定提交的Git原始字节，再跑全量通过，产品代码与测试断言没有变化，初次日志保留。哈希准备脚本曾从cloud目录使用错误相对路径，未执行到网络；更正根目录后生成清单。三个登记的正式文本资源（两个SVG、字体许可证）因同一检出设置只有换行差异，已保存逐字正规化证明；不宣称67个文件全部与旧构建逐字一致。

Worker **`9a176bc1-10e8-440d-9d52-ed488d9b71a8`**／部署 `3c2a3e1a-211b-4e21-8b0e-f7cc23576edf` 于 **2026-10-13北京时间21:13:32** 上线，100%流量。正式域 `hitsoundbox.com`、`workers_dev=false`、`preview_urls=false` 与15分钟cron保持；上传14个变化的正式资产（52个已存在），Wrangler读取81路径含67文件及14目录，无测试素材。

生产 **39／39只读HTTP**及**15个JS／CSS SHA256**全部通过，入口 `index-D4nhBMQa.js`、编辑器 `EditorView-Cz_gTqhD.js` 与验收构建一致；新旧域、匿名API、安全头、默认音效及两种下载HEAD正常。真实匿名Edge **7／7组**首轮通过：首页／编辑器加载、新资源、中央标记居中、正式导入、DEV隔离、帮助新增句及返回首页。页面异常、生产业务写入、OAuth请求均0；2条既有统计脚本CSP拦截单列，无其他异常，不称控制台完全干净。实际帮助截图已查看，浏览器已关闭。

全部证据在 `ui-audit/2026-10-13/loop-timeline-release/`，详见 `RELEASE.md`。未在生产导入测试谱面、云保存、上传或执行迁移；完整循环音量／有谱面快捷操作仍以§2.42／2.43的本机真实验证与线上哈希一致为据。未执行15分钟持续监测；上一Worker `291a6afb-791c-438f-b6e4-c20cbcc6533b` 可作本次功能回退参照，保留地图发送pin、收藏快照和安全预算，优先前向修复。

### 2.45 云端书签、多人讨论与图主权限（2026-10-13，已验收上线）

实现／发布HEAD `cb53fd6` 已备份Private origin/master；Worker `2d733c61-67a0-47e9-b57d-348a34c36803` 于北京时间2026-10-13 22:32:09上线，部署 `8bc8aa3f-40fe-441a-ac8c-d57052379dd9`，100%流量。独立发布工作树排除并行个人主页作品与其它在途改动。发布包3097项全量、200项workerd、正式build／67文件guard、dry-run及21组本机Edge通过；线上42项HTTP／15资源哈希和8组真实匿名Edge通过。2条既有统计脚本CSP拦截单列，无页面异常／业务写请求；没有生产测试导入、云保存、评论、可见性切换或手工迁移。后续合法请求可懒建讨论表／补链接和身份缓存，不能称数据库无变化。旧域禁用、15分钟cron及pin保护保持。详见 `ui-audit/2026-10-13/bookmarks/RELEASE.md`。

用户最终确认云图默认公开、固定访问网址，文件云记录旁复制；只有官网实际上传谱面集的图主在本站登录登记后可切公开／私人。已实现标准书签、选定物件绑定、蓝签悬停加粗与最新评论、点击定位／高亮、评论胶囊与回复。公开访客可读，登录正常玩家可评；保存者管理书签，官方图主权限独立。`.osu` 标准兼容及 `.osz` 未打开难度的云书签覆盖、失败／取消／切账号边界同步实现。

初版截图验收时用户明确纠正书签应位于底部全览条。最终全部蓝签展示／命中迁到OverviewCanvas，上方详细时间轴移除；胶囊整块向上展开、底边与书签留12px。讨论打开时FooterDock保持展开，关闭恢复自动收起。全览空白seek／拖动保留，末尾书签计入全览长度。零宽全览导致旧锚点冻结在实际浏览器中复现，修复为即使无可绘制marker也按谱面中活跃书签更新真实DOM位置；回归先红后绿。

底部迁移后全量 **223文件／3083项** 通过；最终全览／零宽回归 **4文件72项**、胶囊定位／帮助／教程 **4文件64项**通过。完整编辑器及最终受影响ESLint无错无警告，cloud typecheck、后端31文件／468项、真实workerd **200／200**、正式前端build／**67文件产物guard**及正式Worker构建通过。更广的 `eslint src tests` 曾发现6个既有未改文件问题（ResizableSidebar、NotificationBell、ui/badge、ui/button），没有作为本轮修复范围，也不声称整仓ESLint全绿。

最终正式构建在 **127.0.0.1:8840**、独立 `.wrangler/bookmark-audit` D1／R2上的真实Edge **16组功能＋5组权限** 全通过。包括：未云保存禁用；云保存自动初始化；5物件绑定；评论回复；云文件旁复制固定网址；匿名只读；底部Canvas像素覆盖证明hover加粗且只预览最新评论；点击高亮；上方无蓝签；全览普通拖动；自动收起期间锚点保持；Space／Delete／Ctrl滚轮隔离；注入503保留草稿及成功重试；390px窗口、真实390×844／844×390触控胶囊向上展开；图主首次登录权限、私人接口拒绝、登录回跳和Esc关闭、恢复公开网址相同。触控截图等待动画／toast结束另重拍两张，位置复核通过。页面异常为0。保留Canvas读回性能提示、故意503控制台消息与两次主动取消旧GET，不称控制台完全干净。

权限实现以官方 `beatmapset.user_id` 为依据；后端测试用受控官方响应，浏览器权限验收在独立本机D1预置已核验官网缓存，未使用真实官网账号或生产OAuth。官网故障不重公开私人图；持久来源、同set策略、R2后鉴权、最新manifest复查、并发评论INSERT门禁已独立审查。0014／0015及七表备份已覆盖；运行时懒建表，未手工执行生产迁移。彻底移除官网ID后以新文件重新导入的变造副本不可可靠识别，该边界已记载。

实际运行截图、初次测试选择器及抗锯齿阈值失败记录、最终JSON／日志见 `ui-audit/2026-10-13/bookmarks/VERIFICATION.md`。发布前未触及生产业务；用户于2026-10-13对修正后的底部全览条书签和向上评论胶囊回复「符合要求」，已通过截图验收；用户随后明确要求「发布」，已授权本功能上线。

### 2.46 个人主页 Ranked 与坟图（2026-10-13，已验收上线）

本人及公开个人主页按被查看账号的官网上传谱面集展示「Ranked 谱面」「坟图」，放在推荐下方。没有作品时不显示栏目；加载／失败／四页全过滤但仍有后页时仅显示紧凑查询状态。状态准确过滤、官网上传者核对、12项分页、去重、缓存／并发合并、超时、换人／卸载取消、独立试听与服务器可信收藏快照均已覆盖。帮助和原个人资料引导同步，无新增强制教程步骤。

最终 **229文件／3172项** Vitest通过；受影响前端及新增测试ESLint、cloud typecheck、正式前端build／**67文件guard**、正式Worker构建通过。主真实workerd **200／200**，新接口独立真实workerd／D1 **14／14**；上游为受控官方响应。复审补齐元数据正文与难度→谱面集查询整体超时，7项超时回归及相关5文件136项通过；连续空过滤页不再生成空栏目，组件／hook专项42项通过。

最终真实本机Edge **16组**通过：本人双栏、现有推荐收藏保留、三种空栏组合、两栏与推荐／收藏试听互斥、官网链接及本机测试包下载、收藏不发假推荐ID、分页及追加失败重试、公开主页按被查看账号读取、过滤空页推进／有界查询、匿名公开访问与本人登录门禁、390px真实触屏布局及帮助文案。未捕获页面异常；保留两条故意注入502的控制台错误，不声称控制台完全干净。首轮把桌面缩窄误当手机、后续把登录button写成link的验收脚本失败均已归档；对应修正测试配置／选择器后通过，没有以改产品代码掩盖失败。

证据：`ui-audit/2026-10-13/profile-beatmaps/VERIFICATION.md`、`browser-result.json`、`backend-smoke.json`与日志；桌面截图 `profile-both-desktop.png`、触屏 `profile-ranked-mobile.png`。截图谱面为本机模拟数据，未使用生产OAuth或声称读取了用户真实官网作品；本机验收阶段无部署、生产业务写入、手工迁移或新增表。用户于2026-10-13对实际运行截图明确回复「符合要求」，随后要求「发布」。

实现／发布HEAD `6cd3853` 已备份Private origin/master；Worker `1752a5f6-6ffb-4a7b-864d-0accd1cfd559` 于北京时间2026-10-13 22:51:34上线，部署 `913993fb-cce8-49e5-a770-ab043d13f5a9`，100%流量。独立发布工作树基于已上线书签版本aec86cf，排除主目录并行物件编辑改动。

精确发布包重新通过229文件／3172项、200项主workerd、14项独立workerd、16组本机Edge、正式build／67文件guard及dry-run。生产43项只读HTTP／15资源哈希与13组真实匿名Edge通过，公开账号3045895两类真实作品首屏各12张，卡片与响应匹配；无作品隐藏分支仍以本机测试为据。4条既有统计脚本CSP拦截单列，页面异常和业务API写请求均0；首轮证据脚本把收起抽屉当可见按钮的失败保留，修正选择器后通过。无生产OAuth、测试收藏增删、上传、云保存或手工迁移；普通读取可更新限流计数，不称数据库零变化。旧域禁用、15分钟cron及书签／地图发送pin保护保持。完整发布证据见 `ui-audit/2026-10-13/profile-beatmaps/RELEASE.md`。

### 2.47 音效专注与物件编辑（2026-10-13，已验收上线）

上方新增模式选项卡；默认音效专注禁止物件增删／几何变更，物件编辑保留全部音效入口并开放选择下方的圆圈、滑条、转盘。模式、命令历史、键盘、画布与时间轴共用门控，几何撤销／重做不能绕过专注；音效历史仍可用。用户后续要求同刻新物件自动替换旧物件，沿用 ±2ms 容差，删除／新增合为一次可撤销步骤。

滑条左键逐点／同点设红／右键完成；pointerdown 和左键保持按住时的 chorded pointermove 都先结束草稿，优先于快速音效与修饰键。两点 L、三点 P（共线 L）、更多点或红点 B；红点标准重复编码，既有 B 删成三点仍 B，保留导入混合类型。锚点移动／插入／删除／红白转换按拍重算长度，整体平移保留长度。预览不修改模型，松手一步历史，取消／切模式／失焦／换图／模态接管不落草稿。新滑条边缘音效预设和继承标记同步，帮助／引导已更新。

最终全量 **232文件／3246项**、完整编辑器及受影响测试／教程ESLint、正式前端build与 **67文件guard** 通过。最终入口 `index-Rql-Fx6E.js`／编辑器 `EditorView-bWfIiwxh.js`。真实本机Edge **12组** 全过：专注防修改、同刻替换撤销、音效历史可用、右键删除与快速音效隔离、三点圆弧、锚点重算长度、真实多键右键收尾、红点导出读回、模式取消、转盘、800×650布局与插删中点。页面异常及控制台warn/error均0。

用户已在原生弹窗回复「符合要求」，随后明确要求「发布」。本机证据及失败记录在 `ui-audit/2026-10-13/object-edit-mode/VERIFICATION.md`，最终JSON为 `browser-result.json`。该阶段使用正式dist与本机合成图／模拟匿名API；没有运行stable二进制作逐帧对照，参考来源与实现边界已列出。

实现／发布HEAD `1a4ec00` 已备份Private origin/master，基于当前已上线个人主页版本ff802a7的独立工作树。发布包232文件／3246项、正式build／67文件guard与dry-run通过；初次仓库卫生检查发现上一功能本机假密钥占位名称未以test开头，修正测试标记后全绿，非产品或真实密钥问题。66／67正式资源与验收包字节一致，HTML仅行尾空白差异；全部15个JS／CSS一致。

Worker `2c399395-0aa6-4fe2-b5e0-7c9de38c047b`／部署 `9c2715c7-8532-4114-8588-f638ccfe60a0` 于北京时间2026-10-13 23:11:16接管100%流量。43项生产只读HTTP及15资源哈希通过；真实匿名Edge13组验证模式、工具、快捷键、帮助、书签入口、窄桌面及个人主页门禁全过，实际线上截图已查看。4条既有统计脚本CSP拦截单列，页面异常／业务写请求／OAuth均0；首轮错误期待匿名云历史标题的验证脚本失败保留，修正后通过。无生产测试谱面导入、云保存、手工迁移；物件交互完整性以本机12组及线上资源一致为据。书签、个人主页、唯一正式域、cron与pin保护保持，详见本轮RELEASE.md。

### 2.48 滑条时间轴实时草稿与 New Combo（2026-10-13，已验收上线）

用户明确要求滑条绘制过程中上方物件同步终点并部署，随后追加转盘下方 New Combo。时间轴直接读取放置草稿，使用相同路径精度／拍长／起点 SV；纯显示层保持草稿与模型、命中、音频、导出和历史隔离。暂停下一帧刷新，静止保持帧门控。New Combo 支持选中批量切换与一次性新物件预设、Q／自定义键、取消／转盘不消费、混合状态和单步撤销；音效专注仍保护物件。

新增路径／实际放置回归11项、时间轴帧与命中回归5项；New Combo、放置与快捷键专项合计135项通过。完整编辑器及受影响测试ESLint通过，正式前端构建／67文件产物guard通过。首轮全量234文件3279项中3278项通过，唯一帮助格式测试发现同条同时使用 term 和 keys，已改为 term 中标 Q，13项帮助专项通过；首轮失败日志保留，隔离发布包最终全量结果后附。浏览器采用本机正式dist与隔离API／合成谱面，不接触生产业务；详细证据见 `ui-audit/2026-10-13/slider-timeline-combo/VERIFICATION.md`。

准确隔离发布包全量234文件／3279项通过；正式构建／67文件守卫、dry-run通过。与实际验收构建67个文件逐一核对，66个字节一致，只有index.html行尾空白不同；全部15个JS／CSS资源哈希一致。最终真实本机Edge6组通过，3个独立会话均断言最终资源，页面异常与外网请求均0；1条测试Canvas像素读取性能提示单列。首次探针提示及第二轮构建切换触发断言的证据保留，冻结最终构建后全部重验。用户看过实际截图后原生弹窗回复「符合要求」，已验收。

发布沿用最新 Private origin/master `24b8130` 的独立工作树，仅复制本轮前端／测试／文档，后端及配置无更改；上线版本、只读检查及回退边界记录于对应 RELEASE.md，不将历史 workerd 或其他功能计数冒充本轮实测。

实现／发布HEAD `71cc81147893a210231dbc2393aeb399bde11ab3` 已备份Private origin/master；Worker `1d7b3125-6930-49ab-b2aa-08e68c098c51`／部署 `04674bf9-0c56-4f23-bab3-c187dfcce291` 于北京时间2026-10-13 23:43:01上线，100%流量。线上43项GET／HEAD与15项JS／CSS哈希通过；真实匿名Edge16组通过，包括NC位置、Q预设切换与专注模式保护、模式快捷键、帮助、窄桌面、书签菜单及个人页。4条既有统计脚本CSP拦截单列，页面异常、业务写请求及OAuth尝试均0；没有生产测试导图、上传、云保存或迁移，完整绘制／分组依据本机证据和正式资源一致。旧域禁用、cron、地图发送pin和云书签保持。生产截图／日志及主目录旧HEAD交接详见本轮RELEASE.md。

### 2.49 滑条拖尾折返与选中物件点选优先（2026-10-14，已验收上线）

用户要求两项：拖动滑条尾按 ppy 逻辑创建／展开折返；已选中物件不被上层重叠物件影响（此前重叠处再点会选中上层物件），拖动与编辑照常。`updateSliderTailAdjust` 按 ppy 语义重写：候选段尾位置取离拖动前位置最近者，越出路径端即折叠新折返（段数按整段路径数）、拖回另一端展开（平手取小 s）、长度重新拍长吸附，一次拖动一步撤销；偶数段折返尾圈与头重合处同样生效。interaction／sliderParts／TimelineCanvas 命中排序将已选中物件提前：重叠处点击、部位编辑与拖动继续作用于已选中物件，Ctrl+点击才选中上层。配套模型修复：折返数变化时 `invalidateRawNodeStrings` 丢弃导入 raw 尾串（hitSample raw 保留，命令 undo 经 `setSliderSpanState` 保持一致），导出不再按旧节点数直通泄漏旧折返的节点项；音效专注下拖尾照常阻止。帮助新增「拖动滑条尾」「重叠处点选」。

回归先红后绿：stash 修复前 7 项失败（含既有 raw 直通用例），raw 丢弃在写入器与交互两层各新增测试。全量234文件／3286项、完整`src/editor` ESLint、正式build／67文件guard通过。本机真实Edge六项通过：出界折叠（段数1→2、长200、撤销恢复）、音效专注阻止拖尾导出零变化、单段内缩只到细分下限31.25、偶数段展开2→1（长187.5、节点音效还原）、重叠默认点最上层、选中D后在重叠处拖动只动D且Ctrl加选才碰C；页面异常／console／被拦请求均0，最终导出与基线逐字节一致。证据与夹具（AR5 preempt 1200、细分吸附31.25／125ms）见 `ui-audit/2026-10-14/slider-tail-selection/VERIFICATION.md`。用户看过三张实际截图后原生弹窗回复「符合要求」。

发布：主目录即最新线（父链＝线上`71cc811`＋仅文档提交`f0d33d8`／`889eb31`＋本轮功能），未另建独立工作树。实现／发布HEAD `7c035ba` 已备份Private origin/master；Worker `472d37d6-ef92-44d4-a57a-b59cf2287d5e` 于北京时间2026-10-14 12:04:28上线，100%流量，custom domain与*/15 cron保持，workers_dev／preview_urls均false。正式dry-run通过。生产只读核验：健康／首页／编辑器／匿名`/api/me`（user:null）／官方音频HEAD全过，旧workers.dev 404；现役4份主资源（index与EditorView的JS／CSS）与验收构建sha256一致。真实匿名Edge加载生产编辑器确认现役编辑器包为`EditorView-BaIc9_k1.js`，导入本机谱面实测折叠与选中优先、撤销后导出与基线逐字节一致；业务写请求0（仅一条GET /api/libraries只读）、页面异常与console均0，1条既有Cloudflare统计脚本CSP拦截单列。首轮生产脚本误以time 5200（D）断言折叠（实际作用对象为time 4000的A）失败记录保留，修正断言后通过。后端、配置、依赖无改动；无生产OAuth、上传、云保存、迁移或测试数据写入，生产导入仅写入该浏览器本机IndexedDB。生产截图／日志见本轮目录`production-*`与RELEASE.md。

### 2.50 拖尾折返改按 ppy 操作方式：时间轴物件轨道（2026-10-14，已验收上线）

用户更正：「按照ppy的操作方式来啊，只能在上面物件轨道按住滑条尾然后拖动来增加或减少折返次数啊」——拖尾折返唯一手势位置＝上方时间轴的物件轨道（lazer `TimelineHitObjectBlueprint.DragArea.OnDrag`），首轮上线（§2.49）的物件区拖尾手势撤除。`TimelineCanvas` 物件行内、整选滑条尾节点普通按下进入手势：指针时间经新增 `grid.snapTimeToGridLine` 吸附节奏细分线（逐红线段取最近整细分、半步向上取整、多红线段各按其拍长），`spanCount = max(1, round((吸附时间 − time) / spanDuration))`，只改折返数、路径与 pixelLength 永不变，段数不变早退不发布预览；松手回调 `onSliderTailAdjust` 走 `SetSliderSpanStateCommand`（raw 尾串随 `setSliderSpanState` 丢弃，§2.49 模型路径复用）；pointercancel／模式切换／失焦取消并清预览，未移动松手回落部位命中。物件区拖尾＝`startGeometryDrag` 整条平移（lazer 一致）；时间轴尾节点恒在 endTime，无物件区偶数段尾与头重合特例。预览与物件编辑共用 `geometryPreviewRef`，两块画布同帧绘制。帮助「拖动滑条尾」条改写；音效专注仍阻止。

回归先红后绿：`grid.test.ts` 新增 snapTimeToGridLine 6 项；`timelineFrame.test.ts` 新增时间轴拖尾 9 项（预览发布与模型不动、2→1、过头端钳 1 段不截路径、同段数无预览、专注阻止、原地点击、pointercancel、未选中/Ctrl 不进手势、ew-resize 光标）；`objectEditingInteraction.test.ts` 删首轮 4 项物件区拖尾用例、raw 丢弃改走同一命令路径、重叠用例改断言平移。全量234文件／3295项、`src/editor` ESLint、正式build／67文件guard（`EditorView-2C40RmLX.js`／`index-DiNT4_dV.js`）通过。本机真实Edge八项通过（物件区平移、时间轴折叠、专注阻止、过头端零变化、展开收回、偶数段E收2→1、重叠最上层、选中优先＋Ctrl加选），errors/console/blocked均0，最终导出与基线逐字节一致；首轮新脚本误断言「物件区拖尾无变化」（实际平移为正确行为）的failure记录保留。用户看过四张实际截图（timeline-fold／timeline-unwrap／playfield-tail-translate／selection-priority）后原生弹窗回复「符合要求」，并经本机:8845隔离预览亲自试用。

发布：实现／发布HEAD `a81ad2d` 已备份Private origin/master；Worker `3ea086e5-9071-4da3-90aa-3a6f86d11826` 于北京时间2026-10-14 12:40:58上线，100%流量，custom domain与*/15 cron保持，workers_dev／preview_urls均false（旧域404经代理复测）。正式dry-run通过。生产只读核验：健康／首页／编辑器／匿名me／官方音频与SPA兜底全过；现役4份资源（`index-DiNT4_dV.js`／`EditorView-2C40RmLX.js`／react chunk／`index-DfSBc6Fp.css`）与验收构建sha256一致。真实匿名Edge确认现役编辑器包为`EditorView-2C40RmLX.js`，导入本机谱面实测：物件区拖尾平移（x 270、spanCount 1不变）、时间轴尾拖1→2段（像素长200不变）、偶数段E收2→1（节点音效2|4）、重叠选中优先与Ctrl加选，撤销后导出与基线逐字节一致；业务写请求0（仅一条GET /api/libraries只读）、页面异常与console均0，1条既有Cloudflare统计脚本CSP拦截单列。后端、配置、依赖无改动；无生产OAuth、上传、云保存、迁移或测试数据写入。生产截图／日志见本轮目录`p2-*`与RELEASE.md第二轮记录。

### 2.51 四角选区与上方旋转缩放工具条（已验收上线）

用户在原生弹窗确认「仅四角∟、无连接边、选区自动适配、旋转／缩放正上方」设计后明确要求「应用到线上」；实际正式编辑器截图再次回复「符合要求」。本轮纳入现有未提交的选区变换基础，新增路径外缘选区缓存／四角、432×56水平条、局部范围store、动态上缘工具带、框外控制点向上避让、同数量选择revision隔离、session重置及两画布Esc取消保护。音效专注、原中心(256,192)、音效／raw／折返／历史及既有功能保持。

最终238文件／3360项、完整编辑器及受影响测试ESLint、正式build／67文件guard通过；Worker dry-run通过。最终 `EditorView-CvS-rDJS.js` 的真实匿名本机Edge13组全部通过：实际四个独立L／body-path bbox、Ctrl适配／同数量换选区、滑块冻结＋同步预览＋一次撤销、数字／空值／reset、关闭／Esc、专注、节点／身子及直接锚点、物件拖动与时间轴拖尾Esc后松手无提交、切模式／导入替换后的迟来松手保护、顶部／900×760、原生全屏、CDP真实touch横竖屏。最终导出与基线逐字节一致；页面异常、console warn/error、外部请求、业务API写入均0。

首次沙箱 realpath／loopback 可达性错误、脚本选择器／框内移除误断言／导入时序、真实控制点遮挡及顶部预留测试夹具失败均保留并复验；见 `ui-audit/2026-10-14/selection-corners-release/VERIFICATION.md`、run01～07 与 REVIEW.md。后端／配置／依赖无改动，不运行生产OAuth、上传、云保存或迁移；生产发布结果另见 RELEASE.md，未用本机结果冒称线上已验证。

实现／发布HEAD `1706565` 已备份Private origin/master，Worker `f1fbcf77-d0d9-4398-96a3-f5802cc71199` 于 `2026-10-14T17:05:22.100Z` 接管100%。43项GET／HEAD及15资源哈希全部通过；真实匿名生产Edge10组核验准确新包、自动选区、直接控制点避让、滑块／数字／reset一次撤销、Close／Esc、专注门控和两画布拖动Esc后松手无提交，最终本机导出与基线逐字节一致。页面异常、非统计console与API写0；1条既有统计脚本CSP及关联资源事件单列。首轮HTTP相邻脚本路径错误、production01误拦真实头像的失败均保留，修正验收脚本后production02全新匿名context全部通过。夹具仅匿名本机副本，无生产OAuth、上传、云保存或手工迁移；旧域／preview禁用、cron和pin保护保持，完整边界见本轮RELEASE.md。

### 2.52 悬浮胶囊自动换边，删除顶部灰色工具带（2026-10-15，已验收，未发布）

用户提供截图明确不要顶部单独灰层，胶囊被其它布局遮挡时换边。删除工具带及画布top预留；按原画布区域优先上方、再下方、必要时侧边，避让浮窗、控制点和展开底栏。帮助同步；保留局部store、拖动冻结、数值／预览、历史、旋转中心和专注门控。

定位回归旧实现13项失败，新定位20项通过；最终全量237文件／3377项、完整编辑器与变更测试ESLint、正式build／67文件资源guard通过。删除旧预留带测试使文件数减少1；总量含任务开始前已存在的时间轴中点框选改动，不将它们当成本轮新功能。Vite有超过500kB的编辑器chunk提示，构建成功。

真实Edge正式本机包七组通过：上缘翻下／无灰层且画布零位移、默认上方与关开、真实拖浮窗触发换边及恢复、旋转拖动固定与撤销／缩放／重置、自动底栏展开避让与恢复、900×760／原生全屏／专注隐藏、触屏横竖屏。最终导出与基线逐字节一致，页面异常、console warning／error、业务写请求均0。`run02`实测发现底栏动画初始离屏矩形导致漏避让，修正为最终目标矩形后重新build及全量验证，`run03`全部通过；失败截图／JSON保留。

最终包 `EditorView-1UrGeZXd.js`。匿名API与合成谱面、背景均本机隔离，不涉及生产OAuth／上传／云保存／迁移；浏览器和loopback服务验证结束已关闭。用户看过实际截图后通过Windows原生弹窗确认「符合要求」（返回6，记录见acceptance.json）；弹窗明确界面验收不等于发布授权，未提交或发布本轮改动。截图、具体数值和复跑脚本见 `ui-audit/2026-10-15/transform-capsule-flip/VERIFICATION.md`。

### 2.53 时间轴框选固定按下时的谱面时间（2026-10-15，已验收，未发布）

用户明确要求参考 ppy，起点不是固定屏幕 x，而是在按下瞬间记录谱面时间；播放时随内容移动并拉长，另一端跟随指针。`TimelineCanvas` 左键／右键框共用时间范围用于绘制和真正选中，保留既有中点判据、实时进出及 Ctrl/Cmd 起拖前选择。保留拖动阈值与右键松手应用；反拖、缩放／改宽、起点离屏、松手最新时钟终算及起点跳帧签名同步覆盖。帮助已补充，不改音频时钟、物件几何或云保存。

固定 ppy 源码与许可证在本轮 `ppy-reference/`；官方在首次 HandleDrag 初始化，本轮按用户明确要求提前到 pointerdown。8项回归先红后绿；专项3文件／115项通过，最终全量237文件／3384项、完整编辑器及时间轴／lanes测试ESLint、正式build／67文件guard通过。Vite大chunk提示为既有非阻断警告。最终包 `EditorView-Dn1X_LGl.js`。

正式本机包真实Edge三组均首跑通过：连续播放时指针静止，框宽98.99→441.46→1235.43px，起点997.75→655.28→−138.69px，右端始终1096.74px，估计起点时间约2104ms且三次差不足0.5ms；起点与早期物件离屏后仍保留范围。实际W音效导出仅作用于范围内五个物件；Ctrl保留原物件；右键粉框随播放延长且松手应用正确。每组单步撤销后的导出均与基线逐字节一致。页面异常、console warning/error、业务写请求与外网请求均0。

仅在loopback匿名模拟API、合成本机音轨／谱面上验证，没有生产OAuth、上传、云保存、迁移或业务写入。用户看过同次播放三张实际截图后，Windows原生验收弹窗返回6「符合要求」；弹窗明确不授权发布。未提交／未发布，8847隔离预览继续提供试用，刷新 `/editor` 加载新包。完整数据、截图、导出、原生回复及脚本见 `ui-audit/2026-10-15/timeline-time-anchor/VERIFICATION.md`。

### 2.54 90°旋转快捷键改为 Ctrl+<／Ctrl+>（2026-10-15，已验收，未发布）

用户明确要求移除额外 Shift。默认 `Ctrl+<` 逆时针、`Ctrl+>` 顺时针；Ctrl/Cmd 加逗号／句号键与符号写法共用规范化，录键、冲突、存储和显示保持一致。保留修饰键严格匹配、自定义优先、音效专注门控、输入框／模态挂起、长按不重复及一次撤销，不改空间变换算法或其它在途工作。帮助同步。

新增9项测试并修正2项旧断言，旧实现准确失败11项；修复后专项3文件／135项、全量237文件／3393项、完整编辑器及受影响测试ESLint、正式build／67文件guard全部通过。既有编辑器chunk超过500kB提示保留。最终包 `EditorView-B3P_nGex.js`。

真实本机Edge七组通过：音效专注阻止、两方向无Shift旋转及逐物件／全部滑条控制点导出正确、转盘保持、每次单步撤销与基线逐字节一致、菜单／面板显示、录键冲突、自定义绑定与恢复默认、帮助。捕获可信 `Comma`／`Period` 事件均 `shift=false`；页面异常、console warning/error、业务写及外网请求均0。首次脚本误等裸.osu的.osz报告、Esc被已打开胶囊先消费、帮助选择器错误及截图过早处于入场动画的记录保留，最终改正脚本和截图等待后 `run06` 全部通过，不把前几轮记为通过。

用户看过最终实际截图后，Windows原生弹窗返回Yes「符合要求」；验收不授权发布。未提交／未发布，沿用8847隔离预览，无生产请求。详见 `ui-audit/2026-10-15/rotation-shortcuts/VERIFICATION.md`、`run06/`和 `acceptance.json`。

### 2.55 胶囊跟随物件拖动，仅旋转／缩放控件操作时固定（2026-10-15，待验收，未发布）

用户要求拖动物件时胶囊同步移动、实时上下换边；仅调整旋转／缩放时固定。删除 `tfPreviewingStore`／`previewingStore` 及订阅，保留控件自身interaction锁和结束重测。位置继续用画布发布的局部范围store，不改Canvas、几何／音效数据、撤销逻辑或此前在途功能；帮助同步。

真实Edge红灯准确复现选区锚点(280,166.42)→(310,186.42)但胶囊完全不动。修复后专项5文件／107项、全量237文件／3394项、完整编辑器及帮助测试ESLint、正式build／67文件guard通过。正式包 `EditorView-CPw_GwfP.js`；既有大chunk提示保留。

真实Edge五组首跑通过：同一次按住拖动胶囊随移并上→下→上换边、松手不回跳且画布不变；Esc取消与迟到松手安全；旋转／缩放滑块多次移动时胶囊矩形逐像素固定而物件预览变化，结束后跟随；键盘与数值提交保持固定。每次几何操作单步撤销后导出与基线逐字节一致，页面／console／API写／外网请求均0。截图为实际页面，已展示三张；原生验收调用180秒超时，尚未取得答复，不记为用户验收。未提交／未发布，8847隔离预览仍可用。详细证据见 `ui-audit/2026-10-15/capsule-follow-drag/VERIFICATION.md`。

### 2.56 物件完全重叠自动吸附（2026-10-15，已验收，未发布）

用户要求参考ppy新增物件重叠自动吸附。固定官方源码 `adfbb1ca25f7836f0f3577faac334469e6e9e8ae` 的nearby-object规则：当前可见、排除选中项、严格小于6.4谱面单位、圆心／滑条真实路径端点／可见折点，堆叠命中返回未堆叠坐标，多选任一点可带动整组平移。新增 `objectPositionSnap.ts`，目标快照按模型／选择／时间／模式失效；拖动、锚点及放置ghost／提交共用规则。不恢复距离／位置网格，不改时间／音效；保留场内放置边界、原滑条拍长、同刻替换、取消与一步撤销，帮助同步。

4项交互回归先红后绿，另新增14项纯逻辑／放置回归和1项帮助回归。最终238文件／3413项、完整编辑器及受影响测试ESLint、正式build／67文件guard通过。首次build受erasableSyntaxOnly限制，改为显式类字段初始化后通过，不改TS配置；既有大chunk提示保留。包 `EditorView-DFZLS34Y.js`。

真实Edge八组首跑通过：单物件准确坐标及数据保持、新圆ghost／实际落点／同刻替换、多选第二物件吸附及胶囊跟随、偶数折返滑条远端吸附并保持长度／折返／节点音效、锚点吸附、范围外／不可见目标不吸附及取消、新滑条起点／右键收尾、专注禁止。每次单步撤销与基线逐字节一致，最终导出一致。页面／console／业务写／外网请求均0，仅本机匿名API及合成谱面验证。

用户看过三张实际截图后，Windows原生弹窗返回6／Yes「符合要求」，明确不授权发布。未提交／未发布，8847隔离预览保留。官方源码／许可证、差异边界、失败记录、截图、导出及回复见 `ui-audit/2026-10-15/object-overlap-snap/VERIFICATION.md`。

### 2.57 项目可靠性与资源优化（2026-10-15，已验收上线）

用户在审查报告后明确「按照建议去优化」。修正首次物件编辑漏缓存、异步保存快照漂移／清dirty竞态、快照失败被吞及恢复先删资产；保存／打包固定数据，history revision及递增缓存时间戳保护新修改，IndexedDB v5内单事务替换记录／快照／资产／最后打开指针。云文件与单文件版本分别25／10条分页，旧全局200版列表提供游标兼容；当前文件独立核对，发送窗口分页保留已选旧版。新建库和版本发布共用分片入口，ObjectURL失效时释放解码缓存，热共享blob相关快照查询5→2且R2后仍复核权限／版本。修正前端六处ESLint，更新帮助与HANDOVER当前摘要，不重做其它布局或扩大配额。

新增／扩展30项回归，多项先红后绿。最终242文件／3443项、完整前端及测试ESLint、正式前端build／67文件guard、cloud typecheck、正式Worker构建通过；201项主真实workerd包含620版分页及账号隔离端点检查。编辑器大chunk提示保留；workerd两条故障日志是既有删表错误出口探针，不是正常请求故障。

最终真实Edge五组见本轮run05：首次放置600ms缓存与整页刷新保留、真实IndexedDB中途QuotaExceeded全回滚及成功清理、31文件×20版菜单分页／当前旧文件书签、发送窗口与390px／分页保留选中旧版、实际版本管理81MiB字节走9片及取消回收。全部API为loopback模拟，大包为合成临时文件，不冒称真实有效压缩包通过生产配额／扫描；真实后端分片安全以workerd为据。页面异常／console／外网0，12条模拟上传／取消仅在本机，生产业务请求0。

run01的Playwright50MB内存payload限制、run02的英文Close选择器超时、run03后发现的分页重置选择与run04截图行拥挤／入场过早均有记录；修正工具与局部呈现后再核验最终源码。用户查看最终实际截图后，Windows原生弹窗返回6／Yes「符合要求」，随后明确要求「发布」。通过独立发布分支隔离本轮优化，不混入其它未发布在途功能。精确隔离包242文件／3390项、前端及测试ESLint、独立TS、正式build／67文件guard、201项workerd、dry-run及本机Edge五组通过。实现／发布HEAD43d15ef经GitHub官方API按相同blob／tree／commit ID备份Private master；Worker`ee81bb84-9d0a-4852-8930-251ff17b3b95`于2026-10-15T06:16:32.754Z接管100%流量。

生产47项GET／HEAD与15份JS／CSS哈希通过；旧域直连无状态、代理首轮一次根域GET失败均保留，复用其它通过证据，改用代理HEAD确认根域404。真实匿名Edge最终五组通过，实际主页／新编辑器包／首次600ms缓存／刷新和匿名本机保存／分页帮助及本人门禁与公开页核验；5条既有统计CSP及对应资源事件单列，无页面异常、其它console、业务API写入。初次浏览器脚本误用帮助标题并拦截真实封面，修正仅验证脚本后通过，未把首跑记成通过。无生产OAuth、上传、云保存或手工迁移，匿名夹具只在浏览器本机；普通GET可更新限流计数，不称数据库零变化。域名／cron／配额／依赖／pin保护保持。原目录86e16a3及工作文件、索引未重置，后续先安全对齐origin/master。详见本轮RELEASE.md和 `ui-audit/2026-10-15/project-reliability/VERIFICATION.md`、测试／构建／workerd日志和浏览器各轮结果。未触碰既有 `.claude/`、`cloud/.smoke/profile-beatmaps/`，其余在途功能保留。

### 2.58 公众更新日志与完整历史（2026-10-15，已验收上线）

按已验收的本机Figma模板实现公众页面与配套入口。344条来源全部归类，生成194条功能记录（232条源记录被覆盖、112条支持维护说明另列、unreviewed为空），含首次存档原始README支持的6条初期功能。没有时间就明确未知；确切发布证据用北京时间上线时刻，开发留存时刻单独标记录时间，四角选区归10月15日01:05:22。本次页面自身只标内容编写时刻，不冒填上线时间。详细人工核对与7个触及源码但不改变用户行为的维护例外见HISTORY_REVIEW.md。

先红后绿覆盖路由、OAuth白名单、菜单及数据工具；最终243文件／3403项、`eslint src tests`、正式build／69文件生产隔离guard、cloud typecheck与202项真实workerd通过。本机实际Edge最终十组通过：直开刷新与正确主资源、初屏20条、日期重复跳转、全部194条顺序逐项一致、远期全文搜索与组合筛选、空态／输入逃逸、逐批加载与末尾、帮助与前进后退、电脑四尺寸、真实触控模拟320／360／390／横屏844、编辑器未保存取消与不保存后跳转。控制台／页面／业务API写／外网均0。手机为真实Edge触控模拟，不冒称实体iPhone或Safari验证。

首轮发现320触屏登录按钮右缘超3px，仅将极窄屏新增入口文字缩为「日志」并保留完整无障碍名称。第二轮旧脚本误用unsaved-guard控件名导致等待超时，截图实际已有正确离开弹窗，改用leave-cancel／leave-discard后通过。最初workerd新增用例引用别的回调内局部helper已修正；随后本机一次fetch失败及两项遗留活动任务429保留于workerd-resource-failure.log，未修改生产限制，独立新实例重跑202／202。早期缺失帮助穷尽映射的TS错误已补齐；不是隐藏或降低构建门槛。

最终实际截图已展示，Windows原生验收于2026-10-15T09:59:45.1044702Z返回6／Yes；用户此前明确要求按模板发布，本轮不重复索要发布授权。独立发布树基于Private master ff682f2，不纳入原目录未发布交互。实现／发布源a896713已逐Git对象备份Private，Worker205699d9于北京时间18:12:56承接100%，旧域和预览禁用、15分钟cron及pin保护保持。53项GET／HEAD、17资源哈希与真实匿名Edge六组首跑全过，线上全部194条逐项比对一致；5条既有统计CSP及资源事件单列，页面／其它console／业务API写／非统计资源失败0。只测OAuth入口cookie，不完成OAuth；无生产导入、上传、云保存、业务写或手工迁移，普通读取不称数据库零变化。原目录仅定向同步本轮源文件和两个共享位置，仍在86e16a3且索引未变；混合树243文件／3456项、ESLint／build／69文件guard通过，不替代精确发布包结果，不从主目录直接发布。源／发布／线上证据见`ui-audit/2026-10-15/changelog-release/RELEASE.md`。

### 2.59 物件轨ppy框选复核与实时入选（2026-10-15，已本机验收，未发布）

用户再次要求按点击谱面时间固定框起点、播放中延长并实时选中，随后明确「按照ppy的做法去做」。读取同一固定ppy提交的TimelineDragBox、基类BlueprintContainer.Update及时间轴覆盖选择方法，确认其为每帧更新时间范围和物件时间中点闭区间判据，不是外形擦框。复用§2.53已有未发布内核，保留按下时刻锚定的已确认细节（ppy首次HandleDrag才初始化），不为制造改动而重写。

新增circle／slider／spinner三类精确入选帧回归：中点进入前0.01ms不选、进入当帧即选、无新鼠标移动且未松手、长物件只有头部进入不提前选、同范围不重复通知。三项在既有正确实现上直接通过；新增帮助回归先红于缺少指针不动说明，补齐后通过，不伪称本轮内核先红。最终243文件／3460项、完整src/editor与tests/editor ESLint、正式build／69文件guard通过；后端未改，本轮不重跑workerd或访问生产业务。

真实本机Edge连续播放三组首跑通过，指针固定时框宽约101→447→1248px，起点左移并离屏；鼠标未松手时面板明确「选中2个」并有蓝环，实际W导出命中2600／3600／4600／5600／6600ms。Ctrl原选择及右键同范围松手提交正确，每次撤销回基线逐字节一致。页面异常／console／业务写／浏览器外网0。底部文本时钟刷新与Canvas不同，估算锚点相差约32ms，不当作内部时间漂移或精确计量；精确边界由单测验证。

实际截图展示后，原生弹窗于2026-10-15T11:20:07.8132282Z返回6／Yes，问题明确中点而非外形规则、仅本机验收。未提交／未发布／未获得部署授权，正式仍a896713／205699d9；8847刷新可用。详见`ui-audit/2026-10-15/timeline-box-ppy/VERIFICATION.md`、ppy-reference及run01。其它在途源码、旧HEAD与索引保留。

### 2.60 时间轴ppy框选隔离发布（2026-10-15，已验收上线）

用户在§2.59实际截图原生Yes后明确要求「发布」。独立树`codex/timeline-box-ppy-release`以Private master93f7419为基线，仅纳入时间轴时间锚定／逐帧中点选择及必要帮助／公众日志；不混入原目录其它未发布胶囊、快捷键或吸附。精确包243文件／3428项、完整src／tests ESLint、正式build／69文件guard、Worker构建及dry-run通过。后端／依赖／配置不改，202项workerd证据沿用§2.58而非重跑。

发布前以相同Git对象ID备份Private master：源dca7eee1b9f03c39af15c0e8baa5439448f4891a，59文件／49唯一blob。Worker a88f1e80-5f67-468d-b6c7-126773c9b5da于2026-10-15T11:37:19.781433Z创建，北京时间19:37:19，部署2bfe2f88-cc39-4205-8aeb-a82a59b2c4d8接管100%。custom domain、*/15 cron、旧域与预览禁用和pin保护保持。

53项生产GET／HEAD、17资源SHA256首跑全过；实际匿名Edge连续播放三组通过，指针不动且鼠标未松手时面板已显示「选中2个」。起点离屏、Ctrl、右键、实际导出和一步撤销均符合基线。另一个真实匿名页面逐项对比全部195条日志ID／顺序，并实际搜索新增框选条目。时间轴页与日志页各1条既有统计CSP单列；页面／其它console／业务API写／意外外网拦截0。合成图只导入隔离浏览器本机并导出，不上传网站，不做生产OAuth完成、云保存、迁移或业务写；普通GET仍不称数据库零变化。

新增公众条目标19:20:07本机验收留存时刻（record），不冒充19:37:19部署时间；later-updates.json及生成器同时维护，重新生成不丢条目。暂存通用data忽略提示后显式纳入公众源码，没有漏发。原目录仅同步日志配套，混合包243／3461项、ESLint／build通过，旧86e16a3和索引未重置；它不是精确包，不从主目录直接再发布。完整证据见`ui-audit/2026-10-15/timeline-box-ppy/RELEASE.md`、local-release及production01，旧本机记录保留于§2.59。

### 2.61 时间轴外缘接触即框选（2026-10-15，已验收上线）

用户在同次发布中明确更正，不等中心进入，要外缘接触即选。此要求覆盖§2.60中点规则。queryObjectsTouchingWindow按实际14 CSSpx圆形／端点圈外缘扩展起止区间，左右键同规则，忽略额外点击容差及蓝环；绘制查询同样包含视口外缘，不出现可选却漏画的边缘圆圈。时间锚点、播放延长、Ctrl、取消与音效松手提交保持。

16项接触回归及2项视口两端回归先红后绿，含三类物件、缩放1000／2000／4000ms和DPR1／2、精确接触及缩回0.1px不粘环。原缩放中点预期改为外缘相交，非降低验证。精确包243／3437项、完整src／tests ESLint、正式build／69文件guard、Worker构建与dry-run通过；原目录定向同步243／3470项、ESLint／build通过，仍是混合树。

实际截图中心仍在框外约13.5px已选中，用户原生弹窗2026-10-15T12:21:19.5263600Z返回6／Yes同意继续本次发布。源34aa1a0a6755101598c63d615fcfd4a10b04f4c0已同Git对象ID备份Private（88文件／68唯一blob），Worker3631e4a7-cd96-4856-a678-65e35bc9348e于12:25:10.556101Z（北京20:25:10）创建，部署ca78f2ee-48f1-48cc-9eb0-6e82cadb8a32承接100%。配置、后端、依赖、正式public、旧域禁用、*/15 cron与pin保护保持。

53项生产GET／HEAD、17资源SHA256及真实匿名Edge六组全部首跑通过：三类中心仍在框外13.5px已选、缩回即取消，连续播放／Ctrl／右键、实际导出与单步撤销一致；另页逐项对比全部196条并搜索新更正记录。时间轴4条及日志页1条既有统计CSP单列，无页面／其它console／业务API写。合成图仅隔离浏览器本机导入，不上传网站、云保存、OAuth完成或迁移，不称普通读库零变化。前一中点HTTP／资源／日志证据归档*-midpoint.json，当前根HTTP为第二轮，截图在edge-contact/production01。

证据：`ui-audit/2026-10-15/timeline-box-ppy/RELEASE.md`第二轮及edge-contact/VERIFICATION.md。旧HEAD与索引不重置，其它未发布工作不混入。之后只有文档证据提交，不改已验收部署产物。

### 2.62 音效工坊、屏幕／电脑／MIDI琴键（2026-10-16，本机已验收，未发布）

用户明确「按照你的建议去做」，授权实施前述自制音效与琴键建议，不含发布。新`/workshop`独立于谱面编辑器：三层合成、五个程序预设、文件／首页选音导入、裁剪／基准音高、随速或保持时长移调、ADSR及六种可排序效果器；屏幕多指／电脑键盘／可选Web MIDI、配方和单音WAV。独立本机DB、串行草稿写入、离页落盘、首次读取失败不覆盖旧记录、缓存错误与重试、滑块一次撤销和旧异步试听取消配套。只用原生Web Audio与已有MIT Signalsmith，保留完整许可，不新增依赖、采样包、内容API或云上传；原谱面时钟／播放链／云保存不变。

本轮3文件24项新回归，全量246文件／3494项通过；完整`eslint src tests`零错误／零警告、正式build及74文件guard／50正式public、cloud typecheck与202／202真实本机workerd通过。均为当前混合工作树，不称精确发布包；未提交／推送／部署，其他在途文件与旧引用／索引保留。

真实Edge使用正式dist和正式CSP、HTTP loopback空只读API桩；最终`run05`14组通过：实际波形／非静音PCM、屏幕和电脑和弦／输入框隔离、真实滑块拖动单步撤销、逐个效果器／排序／旁路、配方和真实WAV下载、音效解码／裁剪、保持时长WASM移调及刷新恢复、MIDI拒绝／重试／力度／off／断开、帮助隔离与离页、六个桌面宽度和四个触屏宽度、真实CDP双指、首页官方hitclap读取、坏／超长文件保留、IDB读失败不覆盖与写配额失败重试；另核对首页／日志页320／360／390触屏导航完整，最窄触屏仅隐藏非交互Logo，电脑不变。实体MIDI是受控模拟，未接真实硬件；移动为Edge触控模拟，不冒称Android／iPhone真机。

应用页面异常／console warning和error／业务API写／外网请求均0；Edge内置`edge://downloads-hub/`8条preload警告单列保留，不称整个浏览器无诊断。`run02`全页面监测误收内部页测试脚本的localStorage拒绝、`run03`内部页preload严格断言失败均保留，修正观察归属后`run04`13组通过；共享导航窄屏补查与修正后`run05`最终14组通过，原始裁剪测量、首轮11组及初次构建／测试也保留。

完整范围、数据和失败边界见`ui-audit/2026-10-16/sound-workshop/VERIFICATION.md`；截图`run05/01-desktop-workshop.png`／`08-mobile-multitouch.png`等，用户查看后原生弹窗于`2026-10-16T03:39:50.0160570Z`返回6／Yes验收，见`acceptance.json`。本机隔离预览`:8849/workshop`不连接OAuth／生产；不将本轮制作或验收称作上线，未来发布另需授权并补公众日志。

### 2.63 stable原创音效预设三套（2026-10-16，本机已验收，未发布）

用户要求几套自制、对应stable音效的预设或免费音源。本轮用纯程序合成实现玻璃脉冲／木质鼓机／像素电路，每套覆盖本站官方清单45项（不是穷举全部stable音频），合计135份。新增八分类、单项编辑、stable标准文件名、可取消整套下载、循环片段及多触发配方；不复刻官方音频，不用第三方采样，倒计时／掌声不冒称真人录音。旧v1字段往返及短音尾音保留，循环琴键按住／松手规则独立；后端、配置、依赖、正式public与谱面播放链不改。

新增8项预设／打包回归及1项循环生命周期回归，工坊4文件33项；全量247文件／3503项、完整`eslint src tests`零错误／警告、正式build／74文件guard通过。后端202项workerd沿用§2.62，未重复运行，不声称新一轮生产验证。

真正Edge在本机隔离只读预览完成新增6组：三套／45用途、撤销／刷新／改名风格一致、循环真实loop与松手停止、多触发JSON及标准文件名、整套取消、三套实际135 WAV＋135 JSON、六个桌面宽度及触屏分类／折叠；另有14组原工坊功能回归通过。135个WAV逐一核对RIFF／44.1kHz／16bit／双声道、非静音／余量、SHA全部不同、每套7循环的长度与接缝，非循环末端归零。每套ZIP91文件，均在本机审计目录，不进入public。应用异常／console／业务API写／外网0；两个脚本各8条Edge内部下载页预加载诊断单列保留。

`run01`首轮6组通过，复核补充独立presetBank字段以保持导入／撤销／刷新和名称编辑后的风格显示，最终`run02`6组通过；不把开发期新测试括号语法错误称作产品红灯。数据、边界、ZIP与短试听见`ui-audit/2026-10-16/stable-presets/VERIFICATION.md`及`packs/`，逐项证据在`run02/browser-result.json`。用户看过实际桌面／手机截图并获得三段试听和逐项试听入口后，原生弹窗于`2026-10-16T04:02:00.9308549Z`返回6／Yes验收，见`acceptance.json`；不声称用户逐一耳听135项。本机8849刷新可用，未提交、推送或部署，未来发布另需授权、安全合并并维护公众日志。

### 2.64 真实鼓组、音效库副本编辑与页脚来源（2026-10-16，已实现，待验收，未发布）

用户后续反馈原合成效果不佳，明确导入真实鼓组、对接音效库直接编辑、页脚标注来源。三套1957 WAV原字节导入、逐项SHA登记，共约509.4MiB；首屏只取目录，按鼓件／麦克风／文件名筛选与虚拟化。旧合成135项折叠保留。复用原SoundLibraryPanel、store／service，支持官方／用户目录、搜索／刷新／试听及副本编辑；首页／收藏增加工坊交接。失败／取消／账号变化不提交旧读数，原音导入不套旧移调／效果或12%持续电平；不覆盖源库和自动上传。库／内置鼓组30秒、自选文件15秒、20MiB上限，77个15秒以上内置尾音及缓存／导出完整支持。

页脚显示AVL／Glen MacArthur的CC-BY-SA 3.0、Karoryfer的CC0、来源与本地全文；鼓组输出WAV含RIFF INFO作者、来源、许可和修改说明。CC0只标原素材，未知用户素材不冒用许可。不安装／运行SFZ，不声称复现整套鼓件MIDI映射或SFZ混音。原50正式public字节保留，增加1957 WAV及4份目录／来源／许可，合计2011，逐文件allowlist、未登记ZIP与探针仍拒绝。

全量248文件／3513项、完整ESLint零错误／警告、正式build／2036文件guard通过。后端／部署配置／依赖不改，202项workerd沿用§2.62不重跑。真正Edge新增10组通过，含真实三套读取、17.8秒尾音恢复、原音与成品互斥、WAV署名、库目录／搜索503重试、403保留、取消与账号变化、首页交接、页脚与触屏；3条受控HTTP诊断、8条浏览器下载内页诊断单列，应用异常／其它console／外网0。只有1次本机模拟登出POST，其它业务写0；不是生产私有库或OAuth实测。旧工坊14组回归通过。

为真实试用，本机8849预览改为固定正式域的匿名公开库GET／HEAD代理，不转发凭据、拒绝重定向，写请求本机405、OAuth不代理。实际HTTP核对官方45／Lasse2442及音频HEAD200；实际匿名Edge经“本目录”读取真实all purpose clap进入本机编辑，页面／console／写接口0。首次脚本误把父目录当叶子而超时，按原目录规则修正后通过，原始失败保留；产品目录规则未改。普通生产GET可更新限流或懒建数据，不称数据库零变化。

完整证据、源文件登记、测试边界与当前预览行为见`ui-audit/2026-10-16/drum-library/VERIFICATION.md`；截图`run02/01-real-drum-library.png`／`05-source-credits-footer.png`／`06-mobile-real-drums.png`／`public-lasse-edit.png`已展示。原生验收调用120秒超时，`acceptance.json`为unanswered，未取得本轮答复；前轮Yes不能代替本轮验收。未提交／推送／部署，未来按授权安全合并Private master、纳入许可及全部约509MiB音频并维护公众日志。

### 2.65 音效工坊重新排版、预设删减与云保存（2026-10-16，本机已验收，未发布）

再补删减：用户明确「不需要停止」，删除试听区方形停止按钮、Square导入与手机最后按钮38px特例，仅留成品／旁路两按钮，Figma桌面／手机同步；Esc／清音生命周期保持。250／3534、完整ESLint／正式build／2037文件guard再过，实际当前本机浏览器刷新及截图核验通过，见remove-stop-*.log、remove-stop.png、REMOVE_STOP.md；未发布，不宣称本轮已取得新的用户验收。

后续滑块反馈：已统一为3px无描边轨道／10px浅粉滑钮，保留24px操作高度、原生键鼠／触摸与单次撤销；双向参数从零点填色，hover／focus／disabled／减少动态偏好配套，Figma16控件同步。250／3534、完整ESLint／build／2037文件guard再过，专项真实Edge6组首跑通过且异常／console／外网／写0，见`slider-tests.log`及`slider-polish/VERIFICATION.md`。最新index SHA为b226e7dbac9cd0dfa698c7d6f68ddff807f875f6f5f0eb6a49e3b118234d173e；新样式原生确认独立记录在slider-polish/acceptance.json，不复用下方14:45的前一排版Yes。未发布。

新滑块实图已展示，原生弹窗180秒未答复，于2026-10-16T06:55:05.071Z记录unanswered；本次样式尚待验收，实施／测试通过不冒充用户接受。

- 用户明确：预设只留真实鼓组／站内音效库；去多余介绍；Figma重设计整个工坊；自制音效可登录后保存到自己云库或直接导出。覆盖旧“合成预设折叠保留／不接云保存”，不含发布授权。
- 用户选择「初音MI_lai's team」后创建Figma文件`eW8cNgh7mQKac5g2sIt1PH`，桌面／手机／云保存三张可编辑稿、180文字层、自动布局、矢量波形与琴键、共享按钮实例；非整页截图填充。最终画板／变量ID与检查记录见`ui-audit/2026-10-16/workshop-redesign/figma-state.json`。
- 实际页面按左素材架／右波形和声源、包络、效果链／底部琴键重排；手机折叠素材库，云保存和导出置顶，配方管理折叠。五普通合成预设与三套stable预设／整包下载模块已删，手动合成和旧配方、循环／序列兼容保留。精简页脚但完整必要作者／来源／许可／本地全文与WAV署名仍可达。
- 云保存固定当前参数／素材／音高快照，选择本人同来源库追加或新私人库。服务器逐文件流复制完整新不可变版本，复用扫描租约／完整副本容量／审核／CAS，不把整库拉到浏览器。大小写同名409，外人与超管禁写别人库，原可见性保持；外站真实作者derived仍走既有转载审核，不伪造osu ID，不同来源建新库。错误／取消／账号变更、旧渲染迟到与损坏200响应未知结果配套。
- 最终250文件／3534项、完整src／tests ESLint、前后端类型、正式build／2037文件guard通过；2011个正式public（完整采样及原许可）不变。原202组真实workerd重跑及新增11组D1/R2专项通过，出站0。新单测23项涵盖云WAV／来源／身份／未知结果／服务端追加，相关5文件88项通过。默认fork的Vitest临时SSR ENOENT用threads单worker避开；不删除失败证据。
- 最新全浏览器`run07`16组通过：两来源／真实鼓组／六效果器实际PCM／署名WAV／配方刷新／键盘琴键／MIDI模拟错误／手动合成／云保存列表和503重试／本人同来源append／私有库403与搜索竞态／取消登出／匿名登录返回／上传中身份变化／旧render迟到／320–1440响应和双指。errors／非预期console／外网0；8条受控HTTP和8条Edge内置下载页诊断单列，12次写请求全部本机mock。后续仅缩窄站内库CSS避免搜索框与刷新竖排，最终定向截图复核以本轮VERIFICATION为准。
- 前轮浏览器失败为脚本选择器／Radix隐藏树／合成菜单事件／短音过快松手及退出动画同步，保留run02–run06；产品视觉复核另发现站内搜索行宽选择器过泛并已定向修正，不掩盖两者区别。真实MIDI硬件和生产OAuth／写接口未测，不将隔离证据冒充生产写入。
- 最终CSS定向`run10 --visual-only`两组通过，搜索框／刷新横排及站内目录、320–1440响应、真实nearest滚动、触屏双指、390云窗可滚到底均核验，error／非预期console／外网／业务写0。前轮手机图的遮挡来自脚本强制start与尚未结束动画，不冒充产品导入bug；最终测得preview.top461.5、sticky heading.bottom174.5，标题无遮挡。最后仅增加scroll-margin保护跳转，不改业务逻辑，正式构建通过。
- 本机8849仍匿名公开GET／HEAD代理、不转发凭据，写405／OAuth503；刷新可用。实际桌面／手机截图展示后，原生弹窗于2026-10-16T06:45:38.640Z返回6／Yes验收，见本轮acceptance.json，不含发布授权。未提交／推送／发布，混合目录其它在途内容和旧引用／索引保持，未来授权发布须安全对齐Private master并维护公众日志。

### 2.66 工坊多音效组合与独立音量（2026-10-16，本机已验收，未发布）

最终真实Edge `run02`11组通过，15个WAV／ZIP实际内容核对，gain0.5／0.25及混音最多1LSB误差，监听比0.5、最长44762帧一致；页面／console／外网0，唯一写为本机mock logout，16条Edge内部下载页诊断单列。最终实际截图已展示，原生弹窗于2026-10-16T07:41:54.9304544Z返回6／Yes确认本机交付，不含发布。index SHA256为`edb307a53fd9a8c1df383e7fc222ea365e8a122d20bb81a15db9b35e626c0da8`，完整证据见本轮VERIFICATION.md和acceptance.json。

- 用户明确多组音效各自调音／音量、当前单条导出、所选各条打包、所选混成一条导出。运行时逐组history／note／included，Patch可选gain兼容旧配方，16组／原始与解码各128MiB；参数撤销仅当前条，删除最后条保护。多文件／鼓组／站内入口新增，显式更换文件仅当前，首批空占位复用。
- 固定快照串行DSP，单条／ZIP含各条0–200%gain，混音同起点、最长完整尾音、只有超0.95才统一衰减；完整30秒素材加既有效果尾音仍支持。组合试听统一播放已混结果不重复乘当前gain，单条／琴键乘本条gain一次，总监听音量不写入导出。导出取消／身份或路由变化隔离，失败不下载部分；没有可见停止按钮。
- 保留所有文本RIFF INFO及鼓组标准署名／许可／修改记录；混音逐贡献来源合并，ZIP附SOURCES.txt且大小写同名自动编号，不替后续创作赋新许可。云保存固定当前编辑条成品，不改后台或配额。DB仍v1／current，新v2组合原子保存，旧单条迁移、坏整组不悄悄丢弃再覆盖；恢复失败保留原Blob可重导。
- 完整254文件／3562项通过，完整src／tests ESLint通过，正式build／2011静态资源／2037文件guard通过；专项workspace／storage／DSP／player共新增28项。首轮手机实测发现默认空配方JSON键顺序导致未复用占位，规范化比较并保留已编辑历史／音高／勾选后修正；原失败保留，最终手机和浏览器证据见本轮VERIFICATION.md。
- 本机8849仍匿名公开只读代理，不接生产OAuth或业务写，隔离Edge使用随机本机端口及正式CSP；整组恢复、三种实际WAV／ZIP／PCM增益和混合、署名、听音电平、身份取消、删除及手机等证据集中在`ui-audit/2026-10-16/workshop-multi-audio/`。Figma原三画板同步可编辑组合架和导出状态；本轮独立验收另记acceptance.json，不沿用先前Yes。未提交／推送／发布，其他在途工作及旧索引／引用保持。

### 2.67 工坊纵排波形卡与组合旁路（2026-10-16，本机已验收，未发布）

最终`vertical-run02`13组全过，应用异常／console／外网0，1次本机mock注销；实际单条0.5gain、两条相加及三种导出仍保持1LSB误差边界。未选中卡成品／旁路各只启动一次且对应1.015／0.615秒，组合成品带混响1.815秒、旁路1.015秒。最终实际桌面图已展示，独立原生弹窗于2026-10-16T07:56:31.8997871Z返回6／Yes，明确Figma仍旧稿且不授权发布，见本轮acceptance-vertical.json。

用户后续用完整波形截图更正为多张大卡上下纵排，点击卡片后下方共用参数仅编辑当前；又明确可分别试听成品及组合成品／旁路。横向小卡已删除，完整波形、名称、单条成品／旁路、独立音量及组合勾选均放入逐条卡片；当前粉框和参数区标题同步。Inactive成品首次直接试听也切换正确音效，配置后再发声；全局组合成品／组合旁路使用同一勾选快照与独立gain，旁路跳过各条效果器。

未选中卡`TrackWaveform`近视口串行生成真实处理波形，只留1200组双声道峰值和时长，释放渲染AudioBuffer；过期、离屏、重试及切换取消保护。待播卡片清理接入Esc／身份／路由／失焦；手机总监听音量移到组合区，仍不影响导出。原三种导出／本机整组缓存／当前条云保存保持。

完整254／3562、完整src／tests ESLint及最终受影响文件ESLint、正式build／2011静态／2037guard通过；最终index SHA256为`7ab7eab2f475af290fb9f82c332738c16076a375f030f8c66f4839f1fa35e785`。真实Edge、最终截图与本轮独立验收集中在`workshop-multi-audio/VERTICAL_VERIFICATION.md`；旧15:41横排Yes仅历史。Figma纵排更新脚本离线语法通过，但Starter MCP额度拒绝后不再调用，云端仍旧横排，figma-status.json明确currentRequestSynced=false。未提交／发布，旧引用／索引及其它在途工作保留。

### 2.68 工坊卡片内调参、偏移／声像／复制与完整工程（2026-10-16，本机已验收，未发布）

- 用户明确采纳六项建议。唯一参数区放入当前完整波形卡，选择按真实坐标补偿滚动并统一header高度；桌面实测最大0.5px、手机0.28125px。起始偏移0–10s仅组合按采样帧放置；单条／ZIP从零起，元数据记录安排。左右声像覆盖全部试听／输出；复制紧邻原条、新ID／独立history、共享原素材／解码。本机及云恢复共享Blob仅解码一次，原子准备后替换；波形按track＋patch＋note隔离迟到结果。
- 实际混音返回rawPeak／peak／attenuation，显示dBFS和整体降低；混音导出前自动检查，参数更改失效，静默检查独立请求不打断琴键或旁路。实际pan误差≤1LSB，offset混音误差0LSB，前11025帧静音，试听左右起始11026／33076；过载峰1.29999、衰减0.730776、显示2.7dB、输出0.94998。旧三种导出及单条云WAV保持。
- 完整工程支持私人新快照、列表／打开／删除与自含原素材ZIP导入导出，7条／4份原素材全量往返。独立project表复用editor_blobs／usage／原子预留／账号锁／GC，固定UUID重试幂等且拒覆盖，不冒充谱面或绕开原quota。本人权限含超管不可越权、CSRF／封禁／限流、SHA／清单和容量校验、迟到取消／失败保护配套。管理维护元数据备份范围不变，private工程使用完整工程ZIP恢复，不把两张新表脱离共享blob注册表单独恢复。
- 最终257文件／3585项、完整ESLint、前后端类型、正式build／2011静态／2037guard通过。旧202＋原单条云追加11＋新工程9组真实workerd全过、出站0。隔离Edge完整run02 12组b9b8构建通过；最后portal隐藏CSS修复在最终0a6d构建定向2组通过。最终index SHA256：`0a6daf9cc2b5088ff9cdb1ec94d969c2d97b75fed0c3554c788a23a9ab7309f3`。无页面／非预期console／外网，17次写均本机mock，受控503和Edge下载页诊断单列，未执行生产OAuth／云写。
- 首轮浏览器5px标题切换位移已通过统一38px标题行修复；portal文件输入外露已限定dialog隐藏；首轮全测1项因维护备份fixture仍schema2、实际升schema3而失败，更新模拟版本并补备份范围断言，最终全量再过。所有失败留档。详见`workshop-arrangement/VERIFICATION.md`、BROWSER_VERIFICATION.md及workshop-multi-audio/PROJECTS.md。Figma额度限制尚在，不冒称同步最新功能。未提交／推送／发布，旧引用／索引和其他在途工作保持，未来安全对齐Private master再发布。

最终实际桌面／手机截图展示后，原生弹窗于2026-10-16T08:28:05.3183003Z返回6／Yes独立验收，见workshop-arrangement/acceptance.json；明确不含发布授权，生产云写未用于测试。

### 2.69 工坊右侧滚动跟随琴键（2026-10-16，本机已验收，未发布）

用户要求琴键像左侧素材库一样放到右侧随页面滚动。WorkshopPage将琴键变成网格第三项、左右sticky top82px；Controls保留25键事件，只用两个八度wrapper和CSS改成右栏两行。701–1100px素材库上方折叠、卡片与琴键左右排列；手机700px以下保留横键及导航，短桌面右栏max-height与内部滚动。标当前编辑音效、两列参数避免中央拥挤，不改DSP、组合、云接口、数据或导出。

工坊13文件／104项、受影响TSX ESLint、前端类型与正式build通过，2011静态／2037guard保持。实际隔离Edge run03五组通过：1280／1440／1920双次滚动吸附、25键与最低／最高八度、600高短屏末键、320／390／800／822／1024／1100／1101无全页横溢出、手机横向导航与双指独立松开。应用异常／console／外网／业务写均0。最终index SHA256：`b28e03680407097975d6583fc33b526e4df18e124ed69989ece6d679bd9b6387`。

首轮Vitest因沙箱临时SSR缓存ENOENT未能导入模块，指定工作区临时目录后104全过；Edge沙箱首次启动crashpad失败后在获准本机隔离运行条件下完成。run01／02部分松手断言误把CDP touchEnd点列表视为剩余触点；实际pointerup／lostcapture表明结束的是传入id，修正脚本期待后run03五组通过，没有为脚本假设修改产品。证据、实际截图、边界与独立验收见`ui-audit/2026-10-16/workshop-keyboard-sidebar/`。本机8849已刷新，Figma仍受额度限制；没有生产OAuth／写入或发布，不把前轮全量3585项称本轮复跑。

实际滚动截图展示后，独立原生弹窗于2026-10-16T08:44:18.0544312Z返回6／Yes验收，见workshop-keyboard-sidebar/acceptance.json，不含发布授权。

### 2.70 完整音效工坊精确发布（2026-10-16，已验收上线）

用户在最新右侧琴键实际截图原生验收Yes后明确「发布」，授权覆盖完整工坊与必要入口、真实鼓组、成品云音效库、完整私人云工程、多条组合与右侧琴键。独立codex/workshop-release基于Private master 5873e6b整理，排除主目录未发布胶囊、快捷键和物件吸附，保留正式编辑器及其旧保护。主目录旧HEAD／索引不重置。

工坊最多16条完整波形纵卡，参数在当前卡内展开，独立history／音量／声像／起始偏移／琴键音高，支持单条成品／旁路及所选组合成品／旁路。三层手动合成、导入／裁剪、六效果器、电脑／屏幕／可选Web MIDI和配方保留，预设只留真实鼓组与站内库。右侧两行25键与左库同顶距sticky，窄桌面素材库折叠、手机横键。单条WAV、独立WAV ZIP与按帧偏移混成WAV三种导出，完整尾音及作者许可保留；真实峰值／统一衰减可预检。

登录可把当前成品WAV保存到自己的同来源库或新私人库，完整工程可另存私有不可变快照／打开／删除，并支持自含原素材工程ZIP往返。原音SHA、16条／20MiB单份／128MiB总量校验，全量解码后原子替换；共用编辑器云额度、预留、账号锁与GC保护。schema editor v2→v3按认证请求懒升级，只新增两表两索引，无手工远端迁移。**已有工坊云工程后不得直接回滚不认识其引用的旧Worker；回退包必须保留schema3和两处GC保护。** 管理员维护ZIP仍不备份私人工程，完整备份用用户工程ZIP。

正式素材1957个原WAV、534117308字节，加catalog／来源／CC-BY-SA／CC0四文件；逐字节与SHA匹配，按需读取，不首屏下载。精确包258文件／3565项、完整ESLint、前后端类型、build／2011静态／2037guard、正式dry-run通过；真实workerd202＋11＋9、v2升级11断言通过，无出站。公众日志新增6条至202，旧196不变，时刻标为真实验收或文案记录，不冒充部署时刻。详细本机及上线状态以ui-audit/2026-10-16/workshop-release/RELEASE.md为准。

首轮独立Git检出将既有full-coverage.osu夹具转为CRLF，导致两个硬编码LF断言失败；恢复该夹具原Git字节后全量3552通过，未改产品或断言。第一次dry-run早于前端构建，资源guard明确拒绝Missing production frontend build；按顺序完成正式build后dry-run成功，初次失败留档。后端一次性v2脚本Windows动态import路径修正后通过。

发布前发现并修复维护恢复的账号身份边界：users不再DELETE或分批重建；缺失现有账号／身份置换在写前及D1事务内拒绝，全部用户一次原子UPSERT。实际规范列名由PRAGMA校验，拒绝大小写／rowid别名与重复元数据表；用户JSON总量超过1MiB写前413。19项维护单测、真实workerd10组／53断言与最终202项基础回归通过，正常600账号恢复及私人项目／原音保留已核验。修复使用独立前置调查与一次候选审查；审查发现列名别名绕过后已封堵并验证。安全专项证据由Codex Security托管，report_validation.md位于独立树对应target collection；源码回归为tests/cloud/maintenanceRestoreIdentity.test.ts。回退必须同时保留这项身份保护和工坊引用GC保护。

最终前端index SHA256为4f1a50d120daf645a7187598f488ca8d9398decc52c5dfc8573a24ad65969392。精确本机Edge12＋5组通过的355fdf包与最终包仅公众日志新增维护保护记录有差异；DSP／布局未变。一次并发全测的资源复制超过5秒，保留失败日志，最终--maxWorkers=2全量3565通过，未改断言或超时。

实现／发布源`30470e792708c8f7257f06482dd38ffce1f8a292`已按相同Git对象备份Private master；Worker `1e5431cc-0383-4d20-9a26-25a44bf5232a`通过deployment `79042b0b-941d-44d3-87f7-82c707098ef3`于`2026-10-16T09:45:48.817715Z`（北京时间17:45:48）接管100%流量。依赖、Wrangler配置、域名／OAuth、*/15 cron、旧域与版本预览禁用保持。

生产73／73项GET／HEAD及24份JS／CSS资源SHA256核对通过，真实匿名Edge十组和全部202条日志ID／顺序核对通过。应用异常、普通console、业务API写请求与非统计资源失败均0；7条既有统计脚本CSP及7条关联失败单列。没有生产登录、OAuth完成、上传、云保存、删除或手工迁移；普通读取仍可能更新限流／懒建状态，不称数据库零变化。详见本轮PRODUCTION_BROWSER_VERIFICATION.md、production-http.json及production02/browser-result.json。

Git直连GitHub失败后，经已有7892代理按同对象成功备份；production01在第三套音频尚未读取完成时过早断言卡片数，截图和失败记录保留。仅补全真实完成等待后production02十组全过，未因此修改产品。主目录旧HEAD／索引及其他未发布工作保持，不从混合目录覆盖现役；回退继续保留schema3、工坊引用GC与维护恢复身份保护。
### 2.71 素材库风格统一与右侧调音（2026-10-16，已验收上线）

用户以新旧素材列表截图明确要求统一最新风格，并将调整功能放在右侧琴键下方悬浮跟随；覆盖此前卡片内参数展开的位置要求。以真实鼓组紫灰／粉色条目为基准，共享SoundLibraryPanel统一背景、目录、搜索、状态、58px双行条目与轮廓播放／编辑图标；目录和搜索虚拟列表高度同步。编辑器原拖入、缺失引用重绑与绑定数量保持，工坊仍创建独立副本，不自动修改源库。

右侧aside.workshop-sidebar为唯一sticky／纵向滚动区域，琴键在上，当前音量／声像／偏移、包络、效果器、声源及配方在下。中间纵卡仅保留波形、试听与只读摘要，点选后右栏唯一参数区按track id更新；按id重挂参数区，中断旧触摸滑块手势以防切轨后串改。窄栏效果器单列；700px以下恢复正常流、横琴键和下方参数，短屏可独立滚右栏到末端。不改音频处理、云数据、后端、依赖或其它未发布编辑器功能。

精确树基于最新Private发布源ff46ae2，位于C:/Users/<user>/.codex/worktrees/workshop-release/osu-sound-library；6份源码／现有测试在核对主目录仍等于旧版本后定向同步，原HEAD／索引与其它在途工作保留。15文件／137项、完整src/tests ESLint与正式build／2011静态／2037guard通过，最终index SHA256为f01ab93bdcb30cbbda03c26966e2db782c2ce2fb02b9c471a6ca981e1aff88af。实际Edge同一最终包11组核验通过；实际工坊与编辑器图展示后，独立原生弹窗于2026-10-16T10:20:02.4787768Z返回6／Yes。用户随后明确「发布」，授权本轮上线；以ui-audit/2026-10-16/workshop-library-layout/VERIFICATION.md和acceptance.json为准，不沿用上轮Yes。

本机预览http://127.0.0.1:8851/workshop，只读匿名公开库GET／HEAD代理，不转发凭据、写接口405、OAuth拒绝；未改旧8849服务或用户草稿。实现／发布源`8893873d7a106ab981e479374d63d9bce278f28f`已按相同Git对象备份Private master；Worker `4bfdcc15-ac43-4825-900e-37e974761573`通过deployment `08b1f5b0-c2c7-4fbf-a205-f4333ba2fb72`于`2026-10-16T10:26:49.140647Z`（北京时间18:26:49）接管100%流量。正式258文件／3566项、完整src/tests ESLint、2011静态／2037文件guard及dry-run通过。

生产73／73项GET／HEAD和24份JS／CSS哈希一致；匿名Edge增量6组及204条公众日志ID／顺序逐项核对首跑通过。应用异常、普通console、业务API写和非统计资源失败均0，4条既有统计CSP及4关联失败单列。仅匿名读取与临时本机参数，不在生产登录、OAuth完成、导入上传、云保存、拖入或重绑；普通读取仍可能触发限流／懒建，不称数据库零变化。最终index SHA256为`0ddc3e1671988041104f79566f25b3a7cfb70b6a38b0c0e1e1c01e03aa49b3cf`，与已验收f01ab9包仅两条日志变化，音频／UI逻辑相同。

原目录仅定向同步本轮6份源码／现有测试和3份公众日志，旧HEAD／索引与其它在途编辑器功能保留。未从混合目录发布。完整证据位于`ui-audit/2026-10-16/workshop-library-layout/RELEASE.md`、PRODUCTION_VERIFICATION.md与production-http.json；当前精确源码在已附加workshop-release工作树。

### 2.72 工坊琴键／调音分框与内部滚动（2026-10-16，已验收上线）

用户最新明确WORKSHOP-14：琴键和音效调整分为两个独立框，滚动条放在音效调整内部，整体高度不能超过当前视口。覆盖前轮整aside统一滚动。透明aside不滚，琴键独立固定，调音标题固定，仅.workshop-inspector-scroll内部纵滚；短屏44px键高仍保留25键、八度、MIDI与名称，手机维持横键与有界参数区。track.id重挂及既有参数／音频／云工程／导出逻辑保留。

实际截图独立原生验收于2026-10-16T11:09:41.3036605Z返回6／Yes，绑定本机415883构建；用户随后最新明确「发布」，本次授权另记authorization.json，不改写原生记录。本机104项与真实Edge六组及条形追加检查通过；最终发布包只再增加1条公众日志至205，旧204条逐项保持，19:09:41标为验收记录时间。最终精确包258文件／3566项、完整src/tests ESLint、正式build／2011静态／2037guard及dry-run全过，index SHA256为7f7ae0ebaededbf7ea683c07fd8f15c56847f70b3f375596ead0182b20441f44。

实现／发布源b89a8c1c059cf1abd4dfb9bcb7be927eb3291029已按同Git对象备份Private master；Worker e7a5b46b-6eb7-482c-824a-00d6f43b1a25通过deployment b9b71a2b-41fb-4a46-840e-bf2c56ec6f99于2026-10-16T11:17:21.799051Z（北京时间19:17:21）接管100%流量。73项只读HTTP最终通过、24份JS/CSS哈希匹配。首轮5个SPA直链200但入口不匹配，原失败证据保留；仅复查这5项，同URL不加查询串／不绕缓存均与最终index字节SHA完全一致，未冒称HTTP全首跑。生产匿名Edge6组首跑通过，500px首屏／页尾两框有界、参数正文99px；独立内滚不带走琴键／标题，切卡与撤销、390／320手机及205日志顺序全过。3条既有统计CSP及3个关联资源事件单列，页面异常／普通console／非统计资源失败／业务写／阻断外网均0。生产核验无OAuth完成、导入上传、云保存或重绑；普通GET／HEAD可更新限流／懒建状态。

以TEST_REPORT §2.72与ui-audit/2026-10-16/workshop-split-panels/RELEASE.md为准。后端／配置／依赖、1957原采样与许可、域名／OAuth、*/15 cron、旧域与版本预览禁用保持。回退须保留schema3、工坊引用GC及维护恢复身份保护。主目录仅定向同步本轮源码／日志和文档，旧86e16a3引用／索引、其它在途工作、旧8849与8851服务和用户草稿保留；发布使用独立codex/workshop-release精确树。

### 2.73 工坊／音效库加载缓存统一（2026-10-16，历史本机验证，本轮随§2.74上线）

用户在只读审查后明确「按照建议来」，授权统一原音缓存及库列表短时缓存，不包含发布。首页／搜索与工坊共用规范化URL的Blob缓存／在途请求，单个消费者取消不误停其他消费者，全部取消才中止；逐消费者校验Content-Length及真实流字节，保留工坊同源、20 MiB、时长、解码及旧素材保护。普通库只留当前身份内存最多一小时，重新取源复核权限／ETag，不读取旧普通库IDB记录；静态`/samples/`可持久缓存一天。原音内存与持久层分别200项／64 MiB，不缓存1957份完整成品PCM。

库列表同身份／查询内存缓存30秒，保留并发合并；显式force、身份变化和库写入前后立即失效，API／store的revision防止旧响应回填。库创建、元数据、版本、恢复、审核、维护及工坊直接云保存均接入；目录刷新明确force，刷新本库文件同时使本库原音失效。不改视觉、音频算法、后端、配置、依赖、原采样与许可、草稿或公众日志。

最终`npx vitest run`259文件／3624项、`eslint src tests --no-cache`、前端类型与正式build／2011静态／2037guard通过。首次全量3622过／2失败：新增store测试未清上一用例列表缓存，已补beforeEach会话重置；正式资源复制与约509 MiB构建并行触发原5秒超时，构建后正常完整重跑通过，未放宽超时／跳过测试。先红测试中的缺失window.localStorage桩也单列为测试环境问题。原始与最终日志均保留。

真实无头Edge使用当前dist／正式CSP、随机本机端口和独立上下文7组首跑通过；所有HTTP响应no-store，实测同一普通库原音5次试听仅1次GET，随后载入、调音、琴键和成品试听不额外取源；首页与工坊切换复用原音及30秒列表。手动目录／本库刷新产生对应新GET，搜索保持250ms防抖与files范围；真实鼓组重复试听及整页刷新后仍只取一次WAV。页面异常／console／站外均0，唯一POST是本机统计桩。无生产访问、OAuth、上传、云保存、远端D1／R2或部署。

入口SHA256为`fbcc4671922dbe97c8cdce12bc08dbf19281858a9e57af1ad05ba1a775408951`。本机截图、计数、日志及完整边界见`ui-audit/2026-10-16/workshop-loading-cache/VERIFICATION.md`与`browser01/result.json`。这是保留其它在途功能的主目录混合包，不是精确发布包；未提交、推送或发布，不更改原引用／索引或独立发布树。未读取当前生产额度，不把本机计数当作账单实测。

### 2.74 工坊切卡波形缓存与加载优化发布（2026-10-16，已确认上线）

用户明确要求修复后发布，并在新8853预览后聊天确认。全部卡片常驻TrackWaveform，切换选择不卸载Canvas／清图／重算；只留每卡1200组min/max及真实峰值、时长、采样率，素材弱身份和声音参数变化才失效，名称／组合位置／参与状态不影响本条波形。保留近视口串行、140ms防抖、取消与重试。前轮原音共享及30秒库列表缓存同批上线。

隔离pi/workshop-cache-release基于Private999abb3，最终260文件／3596项、完整src/tests ESLint、前后端类型、正式build／2011静态／2037guard与dry-run通过。新增5项波形回归先红后绿。local01脚本瞬时松键在冷渲染完成前按既有契约取消，记录保留；脚本改为按住到起播，未改播放器取消规则。local02八组通过，真实采样20次切换离线渲染3→3、加载0、Canvas及像素相同；声音音量改变更新1次。首次原生No后查明旧8849／8851未同步，新8853独立检查20次切换的清画布／width重置／加载／重挂／渲染五项均0，随后用户明确聊天确认，不伪造第二次原生Yes。

实现／发布源c8210417d1c38f296a938cc171644dc4313c2964已同对象备份Private master。Worker4a296809-c92d-4141-8a55-46ad466dab7f通过deployment3ee11093-f93d-43b2-99a5-50eb8a2de0b1于2026-10-16T12:57:29.634117Z（北京时间20:57:29）接管100%。最终index SHA256为fc9cd77ba080e50e5436f31d07381669c6bf343c52a627af436f88d0fadcd4d4；与确认包仅公众日志两条差异，UI／音频源码相同。

生产73／73只读HTTP、24份JS／CSS哈希和真实匿名Edge7组首跑通过，207条公众日志ID／顺序逐项核对。两张实际鼓组卡切换20次的重算、清图、width重置、加载和重挂均0；改名称／偏移0次，改音量1次。500px短屏、390／320手机、独立内滚、切卡和撤销保持。4条既有统计CSP与4关联资源事件单列，页面异常／其它console／非统计资源失败／业务API写／阻断外网0；仅匿名读取与独立浏览器本机制作，无OAuth完成、上传、云保存、重绑或迁移。普通GET可能更新限流／懒建状态。

WAV与目录保持，SOURCES.txt／cc-by-sa-3.0.txt仅LF／CRLF换行变化，不称两者字节不变；后端、配置、依赖及schema3／工坊引用GC／维护恢复身份保护不变。证据见ui-audit/2026-10-16/workshop-waveform-cache/RELEASE.md、production-http.json、production01/result.json；旧No、预览及本机脚本失败保留。主混合目录旧引用／索引及其它在途工作保持，未从主目录上线。

### 2.75 工坊导出按钮重设计（2026-10-16，本机已验收，未发布）

用户要求重新设计粉色分体导出按钮。独立pi/workshop-export-design基于Private0f7f809，只调整Page／CSS并新增纯展示WorkshopExportButton及6项回归。一体式深色玫瑰外框、粉色图标、细分隔和轻量箭头；格式菜单用Radix单选标识当前模式。原单条WAV、独立WAV ZIP、混音WAV、独立禁用条件、预检和取消保留。其它按钮、音频、后端、依赖、配置和207公众日志不改。

精确设计树261文件／3602项、完整src/tests ESLint、正式类型／build／2011静态／2037guard通过；真实Edge最终5组通过，验证38px高／0px接缝／14px箭头、当前格式、键盘焦点与选择、3次实际合法文件下载、空组合禁用及1440／822／700／390／320排版。异常／console warning与error／站外／API写均0，全部接口为本机桩。首次发现箭头受通用padding覆盖，已限定CSS优先级并加实际尺寸断言；键盘脚本最初未等Radix异步焦点，修正等待后通过，未改键盘业务。旧失败结果与最终run04区分保留。

实际工具栏／菜单截图展示、新8855预览打开后，原生弹窗于2026-10-16T13:32:23.4181352Z返回6／Yes，绑定index SHA256 9a75c64af070f52180ba059b058c0bef1f83eed9b3049c8a3fb98e0d4007fbd8。明确deploymentAuthorized=false，未提交、推送或发布，不沿用上轮授权；旧预览、用户草稿及主目录引用／索引保持。证据见ui-audit/2026-10-16/workshop-export-button/VERIFICATION.md、acceptance.json及run04/result.json。

### 2.76 工坊导出范围、状态与混音复用（2026-10-16，本机完成，待验收，未发布）

用户按建议先实施前三项，草稿分层单独留后续。新按钮直显当前WAV／ZIP与混音勾选条数，固定导出任务显示N/M和具体阶段，取消移至按钮旁，禁用显示原因；菜单沿用独立可用性。每工坊只留最近一次混音PCM、最多24 MiB，参数／源／勾选／位置／旁路隔离，名称不影响PCM但导出元数据仍重建。预检、组合试听与混音导出共用缓存／在途工作，消费者独立取消，全退出才中止；旧快照可完成但不覆盖新缓存，身份／离页清理。原16条／128 MiB／56秒、一次衰减、相对音量、尾音和作者许可规则保持。

独立pi/workshop-export-flow基于0f7f809，最终263文件／3615项、完整src/tests ESLint、正式类型／build／2011静态／2037guard通过；真实Edge最终7组通过。两条音效初始波形计数2，混音预检后4，实际组合试听与WAV导出后仍4；改名／组合名不重算，实际文件名与RIFF更新；音量变化新增1条波形＋2条混音，之后导出不重算。空组合原因、当前单条导出、进度2/2中途取消不下载半包、随后完整ZIP重试和满16条1440／390／320排版通过。API全本机桩，异常／console／站外／业务写0。进度测试只延后原生渲染Promise完成300ms，不把该模拟延迟当作耗时实测。

首次构建不接受TypeScript构造参数属性，改为显式字段，未改编译设置。2条排版原先通过，补查16条发现320px箭头越出外框，已只在360px以下收紧导出控件，run02失败与run03最终区分保留。

实际图已展示，新8857预览已打开，index SHA256为70dff84e2158efa4f092c58a7b8a5a80931749c90e0532e9f6845415a0f48edb。原生验收调用120秒未取得有效答复，记录unanswered，不借用上轮Yes，不称已验收。未提交／推送／发布，公众日志仍207；storage.ts、workspace.ts、DB和草稿结构、后端、配置、依赖及旧预览／用户草稿均保持。证据见ui-audit/2026-10-16/workshop-export-flow/VERIFICATION.md、acceptance.json及run03/result.json。

### 2.77 工坊钢琴、吉他与小提琴采样（2026-10-16，本机已验收，未发布）

用户按建议增加四类CC0原始采样并明确排除日本乐器。KW钢琴66、古典吉他48、Black And Green电吉他1584、VSCO独奏／小提琴组292，共1990 WAV／901595982字节，逐原件SHA和字节核对；原1957鼓组保持。电吉他另外192个未取得定音映射的原包条目不纳入，catalog逐项列明，不把筛选结果称作完整原包。新增逐包许可／readme与来源说明，正式public2011→4011，构建4037文件；未登记WAV／ZIP／探针仍拒绝。

新「乐器采样」入口沿用现有风格、58px虚拟列表、奏法／音名／文件搜索和空态／重试，切来源保留筛选，初次只取目录。SFZ只读取中心键、不执行完整音源；电吉他E3文件实际按MIDI40／E2，小提琴组A2文件按MIDI57／A3，避免猜错八度。导入、原音试听、重置与完整工程保留原音中心键；原作者／CC0原素材说明进入页脚、WAV INFO、ZIP SOURCES和云保存声明，不把用户后续创作自动改CC0。旧来源drum判别值及草稿／工程DB版本保留，新增已知包ID／可选rootNote，音频处理、原取消／身份／预算、波形缓存与导出保护不改。

独立pi/instrument-samples基于Private发布记录0f7f809，精确261文件／3605项、完整src/tests ESLint、前端构建类型与cloud typecheck、202／202隔离真实workerd、正式build／4011静态／4037guard通过。真实Edge最终10组通过，四种实际原音各只GET一次、单条／ZIP／混音七份真实文件、音高／重置、完整工程ZIP往返与刷新、旧入口、320／390手机和700px短屏桌面均核验；页面异常／console warning与error／外网／业务API写均0。不是1990条逐一耳听，原音全量一致依据SHA／元数据。

首轮新增测试模块尚未实现未收集、FreePats直连超时／改代理续传、bsdtar不支持Delta／改已有7z-wasm、导入映射default_path／默认中心键补齐、依赖未挂载／夹具CRLF／清单翻倍复制超时，以及Edge零时长琴键点击未起声的失败全部保留；仅修具体环境、导入器与验证脚本，未放宽资源断言或改播放器，不称全首跑。完整证据见`ui-audit/2026-10-16/instrument-samples/VERIFICATION.md`、import-verification.json与run01／run02。

实际截图展示并打开新`http://127.0.0.1:8859/workshop`后，独立原生弹窗于2026-10-16T15:02:45.5042382Z返回6／Yes，本机验收通过、不含发布。绑定index SHA256 `8341b179e7c3ea3ebbcbedb18ff44e8fb35bae906138330fe2f591406769d8ee`。主目录只定向同步本轮文件，Page／combination保留未发布导出改动，旧86e16a3引用及索引字节、旧预览与用户草稿保持；主目录完整264文件／3657项、完整ESLint、正式build／4011静态／4037guard通过。

未提交／推送／发布，公众日志仍207。新预览基于线上基线，只增加本轮采样，导出按钮／流程的其它预览保持独立；不代理OAuth或凭据，写接口405。没有生产登录、上传、云保存、迁移或部署；未来发布须同带新静态文件与共享来源解析，回退保留新增ID／rootNote、schema3、工坊GC、地图pin及维护恢复身份保护。

### 2.78 指定8857导出按钮与四类采样合并发布（2026-10-16，已授权上线）

用户最新明确发布且指定8857导出按钮，要求带上本次采样包。该聊天同时确认本轮界面选择与发布范围；原8857 unanswered和8859本机Yes均保留，不伪造新的原生Yes。独立pi/workshop-export-samples-release基于Private0f7f809，8857组件／CSS／显示策略／24MiB混音缓存逐文件核对，只在Page／combination叠加采样来源与原音音高配套；包含四类1990 WAV／901595982字节，排除日本乐器／草稿分层／其它在途编辑器功能，旧1957原音保持。

精确264文件／3624项、完整src/tests ESLint、前后端类型、202／202隔离workerd、正式build／4011静态／4037guard和Worker dry-run通过。Wrangler遍历4086条中49条是目录，不是新增未登记文件。最终包实际Edge导出7组＋采样10组全部首跑通过，含8857缓存计数2→4后试听／导出不增加、进度取消及320px满16条，四类各一次原音GET／正确音高／WAV、完整工程往返刷新与ZIP／混音。入口SHA256 `a68a464037c317769c06f2e600b3e7f24dceb0395694e75434d9205162d3660b`；合并实图已展示。公众日志新增2条至209，原207逐项保留，23:15:15明确标文案记录时间。

实现／发布源 `7beaf8b01dd7f7dd03932b6fe692743550a8fab0` 已通过7892代理非强推备份Private master，官方GitHub API同对象核验。首次全暂存空白检查被原始readme与CLI日志行尾空白拒绝，提交未产生，随后push仅up-to-date；保留原件，对自编文件检查后提交成功，不称第一次push已备份。上传2017文件、复用2019，SDK资源上传自动重试一次后全部成功，未改配置或依赖。Worker `fdb31108-a1b0-4cb1-9b72-569860f362cd` 于 `2026-10-16T15:35:04.418Z`（北京时间23:35:04）接管100%流量；唯一自定义域、OAuth、*/15 cron、旧域／版本预览禁用保持。

生产88／88项GET／HEAD和24份JS／CSS哈希首跑通过，新目录及逐包许可／readme逐字节一致，四类新原音与三旧鼓组抽样通过，未逐一下载全部原WAV。实际匿名Edge8组首跑通过：现役8857外框／菜单／4条计数、四类采样各一次原音GET／真实起声／中心键／独立卡／带许可WAV、ZIP／混音、390／320和209日志ID／顺序逐项一致。页面异常／普通console／非统计资源失败／业务API写／阻断外网均0；2条既有统计CSP和2个关联资源失败单列。只有临时匿名本机制作与文件下载，无生产OAuth完成、上传、云保存、删除或手工迁移；普通读取可更新限流／懒建状态，不称数据库零变化。

证据统一位于`ui-audit/2026-10-16/workshop-export-samples-release/RELEASE.md`、authorization.json、github-backup.json、deploy.log、deployments-after.log、production-http.json和production01/result.json。发布后仅文档／证据备份，不改已发布源码／dist。主目录旧86e16a3引用／索引、其它在途工作与旧预览／草稿保留，不从混合目录直接再发布。回退须保留新增包ID／rootNote解析、schema3、工坊引用GC、地图pin和维护恢复身份保护。

## 3. 编辑器关键测试速查（tests/editor/）

### 渲染/动画（双模式）
- `renderMode.test.ts` — editorAlphaAt/gameplay alpha 曲线、双模式绘制分支、
  统一装饰（蓝虚线选中环/聚焦红环；hover 白环/红点已删）、滚动球统一（0.9R 半透明纯白）、
  身 rim 直接变色（bodyRimStyleOf → 缓存 rim 变体，裁切挖圆已删）、
  **物件完全消失后节点环常驻（蓝虚线/红环保留；身 rim 高亮随 body 消失、无残留轮廓，
  2026-10-07 v2）**、
  visibleAt 窗口、官方默认 combo 四色。
- `hitcircleLayers.test.ts` — 圆圈两层结构（hitcircle→数字→hitcircleoverlay 白环压数字）、
  两模式动画统一、外圈黑阴影边已删、editor 白化回归。
- `hitExplosion.test.ts` — gameplay 命中爆炸 = 两层小炸（1→1.4R easeOutQuad + 渐隐）
  + 数字 65ms 渐隐；无白闪/combo 环/大球；节点独立起爆；editor 白化回归。
- `sliderArt.test.ts` — 滑条绘制顺序（body→尾圈→tick→折返→头→球）三阶段断言。
- `libraryTree.test.ts` — 编辑器音效库文件树（父级只展开、末级才列出该目录文件，与主页一致）。
- `volumeModel.test.ts` — Alt+滚轮音量（滚轮换算、lazer 加速 / 细粒度累计、隐藏时第一格只弹出、
  悬停目标 / 无悬停 = 主音量、本机持久化）；`outputBus.test.ts` / `sampleCache.test.ts` 补主音量 / 音效音量增益。
- `eventBatching.test.ts` — 模型事件批处理（批内不派发、按类型合并去重、嵌套；W 同款命令批 / 撤销重做 /
  executeBatch 只让派生状态重算一次）。
- `valueStore.test.ts` — 高频值外部 store（同值不通知、取消订阅）。
- `virtualWindow.test.ts` — 列表虚拟化窗口（顶 / 中 / 底、少量条目、首帧视口未知、越界钳制）。
- `sliderTick.test.ts` — tick 对齐 ppy（SliderTick preempt、出现淡入 + OutElasticHalf 回弹、到 tick
  时间起 150ms 放大淡出、折返 span 重新出现、白边圆 + combo 0.3 外观，两模式相同）。
- `sliderNodes.test.ts` — 节点独立计时、折返箭头动画（出现 2×→0.7R、无黑边微发光、
  1/1 拍脉动、随节点消失）、body 两模式 700/240ms 曲线。
- `numberFade.test.ts` — 数字 65ms 渐隐；滑条头数字 fadeIn 跟随物件渐显（不提前全亮）。
- `sliderHeadNumber.test.ts` — editor 滑条头数字随白化渐隐（多折返场景）。
- `numberFont.test.ts` — Venera 位图数字字体（2026-10-07）：BMFont v3 二进制解析
  （手工最小二进制 + 真实 Venera-Bold.bin 资源快照）、layoutDigits（advance/kerning/
  baseline 包围盒）、drawNumber（缩放/居中/按色染色缓存）、Playfield 与时间轴行
  接线（sprite 优先、fillText 回退）。

### 交互/输入
- `interaction.test.ts` — 点选/Ctrl 加选/框选（含 onBoxChange 矩形上报）/右键删除/
  部位级命中/hover 追踪。
- `sliderParts.test.ts` — 部位命中几何（节点让位/重合收敛）、时间轴物件行部位命中、
  **body 完全消失（endTime+240）后不可点（2026-10-07）**。
- `shortcutManager.test.ts` — 33 动作注册表（含 Z/C/X/V；2/3/4 放置工具键已删；2026-10-08 新增
  Shift+Q、Alt+Q/W/E/R、Ctrl+Shift+←/→）、绑定匹配（修饰严格，含 Alt；Alt 组合按物理键）、冲突检测、
  覆盖持久化、DOM dispatch、按住不放 repeat 过滤。
- `samplePoints.test.ts` — 样本点跳转（lazer seekSamplePoint：圈 / 滑条头·身子·折返·尾 / 转盘，1ms 容差）。
- `wheelSeek.test.ts` — 全局滚轮（步长 = beatLength/divisor、Shift ×4、排除区、
  触摸板累计阈值）。

### 音频
- `schedulerDup.test.ts` — 排程叠层金丝雀 16 场景（回跳保险 reset 回归）。
- `timeStretch.test.ts` — 变速不变调路由（signalsmith-stretch）/时钟不变性/哨兵播完。
- `outputBus.test.ts` — 主总线限幅增益链（preGain/WaveShaper/postGain 恒等直通）。
- `slideLoop.test.ts` — 循环声道（活跃区间重算/淡出停止）；2026-10-07 扩展：sliderwhistle
  （本体 whistle → 附加组 bank，节点 whistle/本体 finish·clap 不触发）、spinnerspin（EndTime+5
  控制点 bank、SpinsRequired 公式与 =0 不发声、autoplay 变频曲线与 lazer 常量、逐帧变频、
  300ms 淡入、自然结束 240ms 淡出 vs seek 快速淡出）、loopKey 多循环独立、spinnerspin 预览变频。
- `sampleCache.test.ts` — playLoop 淡入/初始速率/setRate/stop(fadeOutMs) 线性淡出与无 ramp 回退。
- `sampleResolver.test.ts` — 含无 bank 样本（spinnerspin/spinnerbonus）LookupNames 回退 spinner/。

### 画面插值时钟（2026-10-08，修播放时时间轴竖线残影；osu-framework InterpolatingFramedClock）
- `interpolatingClock.test.ts` 10 项（常量对照、暂停 ≡ 源、阶梯源下每帧增量稳定、贴源、变速、不倒退、漂移恢复、事件 / 大跳变对齐、转发）。
- 浏览器实测（MIMI，模拟 60fps 采样）：修前每帧推进 6.7–21.6ms（AudioContext.currentTime 每 10.67ms 成块跳）；修后画面时间速率 0.92–1.06×（均值 1.002），与目标偏差 ≤ 6.1ms，暂停零跳动。

### 滚轮平滑过渡（2026-10-08，lazer EditorClock.SeekSmoothlyTo）
- `heardClock.test.ts` +6（暂停中 300ms OutQuint 曲线、targetTime 连滚累加、播放中 / 超 5000ms 直接跳、其他时钟事件结束动画、seekAnimating 含跟随宽限）。
- 浏览器实测（MIMI）：滚一格后画面进度 30ms 0.41 / 60ms 0.67 / 100ms 0.87 / 300ms 1.0；快速三格按目标累加（267 → 397.8 无少走）。
- 线上实测发现：后台标签页 / 卡顿时 300ms 动画期间没有帧 → 时间轴停在半路（播放头 x=449 而非中线 376）。修：`followClock.test.ts` 4 项（播放 / 动画逐帧跟随、结束补一帧、整段无帧靠 seekSerial 补帧、scrub 不跟随）+ `heardClock.test.ts` +1（seekSerial）。修后本地与线上（版本 6b8412bb）均为：动画期间零帧、之后一帧即落到中线（373–378，中线 376）。

### 红 / 绿线两道标签 + 点击弹浮窗（2026-10-08）
- `timingMarkers.test.ts` 13 项（含 markerInk 2 项：线上实测发现悬停文字没变白——嵌套混色出 NaN 被画布忽略；BPM / 音效文字、键、两道排布、挤 → 短文字 → 小色块、右缘翻转、视图外裁剪、标签 / 引线命中、展开宽度命中、悬停动画趋近）。
- `timingPointPopover.test.ts` 改写 +6（× / 浮窗内 Esc → onClose 且不冒泡、箭头位置 / 隐藏、placeTimingPopover 三种边界、锚点仓库 0.5px 去重）；删除 `timingHover.test.ts`（被取代）。
- 线上（版本 6b8412bb，页内合成 .osz：密集绿线 1500 / 1650 / 1700ms）：短文字 `N`、小色块、完整 `S3 · 50%` 各就其位；小色块悬停展开为 `D2 · 55% ▾`；悬停文字纯白（像素校验）；点击弹窗箭头与线差约 1px、Esc 关闭；测试工程已删除。
- 浏览器实测（MIMI，800×450 1:1 + 像素化放大）：两道标签互不遮挡、引线不盖细分线；悬停动画（变亮 / 白字 / ▾ / 引线到全高）；点击弹窗箭头与线差 ≤1px，滚动后仍跟线；改音效组 → 撤销后浮窗显示还原值；切换另一条、再点同一条收起、点外面、Esc 均正确。

### 整蛊图排查与加固（2026-10-09，nora2r - B.B.K.K.B.K.K.）
- 命令行用项目代码跑 [V] / [CS7(25%)]：解析 64 / 14ms、派生 44 / 7ms、事件表 4 / 2ms，无警告；同屏最多 32 / 22 个滑条；全部滑条画布累计 306 / 193MB（缓存加上限的依据）；.osu 往返按段比较物件与红绿线等价。
- 浏览器（本机 dev，`test.localhost` 独立存储）：导入 0.5s 无报错；全图逐段跳 61 处每帧 ≤4ms、新建 798 张滑条画布；导入报告列出 11 个附带文件；导出 .osz 与原包 15 个文件名一致；刷新恢复后再导出仍 15 个；DB 升到 v5、extraFiles 11 条。测试数据与临时拷贝已删。
- `sliderBodyCache.test.ts` 4 项（同 key 只画一次；超像素上限淘汰最久没用的、刚用过的留下、被淘汰的再用重画；invalidate 归零；默认上限）。
- `oszExtraFiles.test.ts` 6 项（导入保留皮肤图 / 子目录 / .osb、排除背景、其他类型忽略进报告；个数 / 单个 / 总量上限；导出原路径入包、.. / 反斜杠 / 盘符净化、同名冲突跳过不改名；资产存取与级联删除；云端清单带附带文件并读回；旧版清单无 extraFiles 照常读回）。
- `generalSampleSetNone.test.ts` 3 项（None / 0 原样写回、Normal 照旧、改成别的按新值）；`projectAssets.test.ts` DB 版本守护改为 5。

### 红绿线音量 0 按 stable 最低 5% 播放（2026-10-09 用户反馈）
- 排查：`controlPoints.samplePointAt` 里 `r.volume > 0 ? r.volume : general.sampleVolume`——文件里明写的 0 回退 General.SampleVolume（默认 100）= 当成最大音量；音效组（红绿线 0 → normal、物件 normal 0 跟红绿线、addition 0 跟有效 normal）、序号、物件级音量（0 = 跟红绿线）核对与 ppy 一致。
- `controlPoints.test.ts` 改 1 + 增 1 + 改 1（0 → 5%、不回退 General；1–4 → 5%、范围内原样；早于首行回退第一行时音量 0 → 5%）；`eventTable.test.ts` +1（红绿线音量 0：物件不写音量 → 5%，显式 40 照旧）。

### 物件外观 = 判定半径 × 0.92（2026-10-09 用户对比 stable「间距不对」）
- 排查：截图对应 MIMI 144205 那组；用项目解析 + 堆叠代码算出该段堆叠高度全为 0、按原始坐标画，截图反推位置与 stable 一致、缩放等比；差别在圆的大小——stable 默认皮肤看得见的圆约为判定半径 92%（截图实测 ≈93%），我们按判定半径画，144816 / 144903 两圈（圆心距 72.53 < 判定直径 72.99）贴在一起，stable 留约 5.4 osu!px 缝。
- `objectVisualScale.test.ts` 3 项（外观半径 = 判定 × 0.92；这两圈判定半径下重叠、外观半径下缝 > 5；PlayfieldCanvas 两处交外观半径、sliderParts 判定不用外观半径）。
- 浏览器实测（本机 dev，MIMI 跳到 02:24.627 与截图同一时刻，沿两圆心连线读画布像素）：「4」外环在离圆心 42–49px（外观半径 49.9px），「5」外环在 58–65px，两环之间约 7–8px 无环色 = 缝（预期 8px）；修前重叠。

### 全站弹窗过渡动画（2026-10-09）
- `popupMotion.test.ts` 8 项（`nextPresence`：打开立即显示、关掉保留进入出场、出场中重开 / 换内容立即回 open、无变化同对象、出场时长 100–200ms；index.css 定义 anim-* 进出场类与减少动态效果；**@import 全在最前**（tw-animate-css 失效的根因）；自己写的弹窗都挂了动画类）。
- 浏览器实测（本机 dev，读计算样式）：顶部菜单 osu-menu-in → 关闭时 osu-menu-out/closed → 卸载；帮助 / 快捷键对话框 osu-dialog-in + osu-overlay-in → osu-dialog-out + osu-overlay-out（pointer-events none）→ 卸载；红绿线浮窗 osu-popover-in；「+」圆钮 osu-pop-in；手机端抽屉 drawer-left + overlay-in → 点遮罩 / 选分类 drawer-left-out → 卸载；A/B 对比栏 osu-bar-in → 关闭 osu-bar-out（pointer-events none）→ 卸载。Radix 帮助对话框：修 import 前计算动画为 none、构建 CSS 无 `@keyframes enter`；修后 enter / exit，渲染一帧后卸载。
- 线上（版本 640f4442）：样式表含 `@keyframes enter` 与 `osu-overlay-in`；Radix 帮助对话框计算动画 = enter；编辑器「文件」菜单 osu-menu-in → osu-menu-out/closed → 卸载。

### 编辑器等谱面背景图加载好再退加载动画（2026-10-09 用户追加）
- `editorPageReady.test.ts` 4 项（缓存没恢复完不算；没有背景 → 好了；有背景要等 load / error；加载完的是上一张图不算）。
- 浏览器实测（本机 dev，MIMI 有 1920×1080 背景）：首页 → 编辑器 = 234ms 换页、667ms 背景图挂上、678ms load、693ms 才淡出（淡出时 img.complete 且有尺寸）；退场后截图即带背景的完整编辑器。空白编辑器（`test.localhost`，无背景）照常在最短停留到点（665ms）淡出。

### 页面跳转加载动画 + 标签页图标（2026-10-09）
- `pageTransition.test.ts` 10 项（假时钟：首次打开即盖住、首页好了立刻淡出、一直没好最长等待后退场；跳转先淡入盖严才换页、好了 + 停够最短时间才淡出、没好一直盖着、旧页的「好了」不算、淡入途中改目标只换一次、holding 中改目标立刻换并重新计时、leaving 中改目标反向淡入、跳到当前页不动、相位上报顺序）。
- `pageLoaderAssets.test.ts` 9 项（第一帧 holding + 读屏提示；没有内联脚本；CSS 兜底隐藏；扁平化：遮罩样式无渐变 / 阴影 / 模糊、图标无渐变；减少动态效果降级；淡入淡出时长与控制器一致；图标引用、SVG 无脚本 / 外链）。
- 浏览器实测（本机 dev，MutationObserver 记相位与页面切换）：首页 → 社区 = 9ms 淡入、232ms 盖严才换页、654ms（= 换页 + 最短停留）淡出、1022ms 退场；首页 → 编辑器同理（内容 573ms 出来、654ms 淡出）；把社区库列表请求人为拖慢 → 遮罩一直盖着，数据到了（4267ms）才淡出。扁平版逐帧截图：缩圈收拢、双色弧 / 点线环转动、三色频谱与进度条流动；图标放大检查清晰。
- 线上（版本 4671a1f6）：/favicon.svg 200 image/svg+xml，页面含 #page-loader，CSP 未变；启动后遮罩自动退场（data-js 已打上）；首页 → 社区 = 233ms 盖严换页、等真实数据到（775ms）才淡出、1149ms 退场。

### 「−」只对准红绿线本身（2026-10-09 用户反馈「有绿线的地方还显示 +」后定）
- `quickTiming.test.ts` +8（`quickMatchMs` 换算 / 封顶 / 下限；偏离细分线几毫秒的红绿线按范围认、取最近；新绿线按范围对齐物件；`pickQuickTarget`：离线 4px 内 → − 对准线本身（错开网格也一样）、同刻红绿两条都给、线优先于细分线、两条挨着取近的、附近没线 → 吸附细分线出 +、范围外 / 0 之前 → 无）。
- 浏览器实测（本机 dev，`test.localhost` 空白编辑器导入页内合成 .osu：红线 0 / 绿线 1000 / 绿线 1280——偏离 1250 细分线 30ms ≈ 7px）：逐像素扫 x 940–975 → 948–960 出「+」对准细分线 957.7，961–968 出「−」对准绿线 964.4；真实鼠标在错开的绿线上展开「删除绿线」→ 删掉，本机缓存只剩 r@0 / g@1000。测试数据已删。

### 删到完全空白后本机缓存不更新（2026-10-09 修）
- `localCache.test.ts` +4（`isBlankProject` 各项内容；有内容照常写；删到空白且没快照 → 记录 + 音频整份删掉、启动不再恢复；保存过 → 写空白草稿、快照不动）。
- 浏览器实测（本机 dev，`test.localhost` 独立存储的空白编辑器）：加一条绿线 → 1.5s 后本机缓存 1 条（g@250）；删掉 → 缓存 0 条；刷新 → 空白编辑器、没有「已恢复」提示、没有绿线。localhost 上原有的 MIMI 照常恢复。
- 线上（版本 5fccca29，空白编辑器）：加绿线 → 本机缓存 1 条；删掉 → 0 条；刷新 → 空白、无「已恢复」提示。

### 红 / 绿线区域标记（2026-10-09）
- `timingMarks.test.ts` 13 项（第一次勾 = 起点、再勾 = 终点区间含两端（正反向）、取消一条只去掉它 / 取消待定起点、区间后再勾 = 新起点并合并、同刻红绿按「红线在前」定先后与存放顺序无关、起点已删 → 新起点；勾选框状态（起点 / 终点角色、条数只算还在的线）；粉色线分段（连续成段、中途取消断开、单条起止相同）；改动只同步改了的那一项、已相同跳过、BPM 不动）。
- `timingPointPopover.test.ts` +2（勾选框状态与 onMark、起点 / 终点角色文字；有标记才显示条数与「全部取消」）；`helpContent.test.ts` 改分节顺序（新增「红线 / 绿线」节，「细分线下的 + / −」移入）+1（标记说明关键词）。
- 浏览器实测（MIMI，1400×850，画布取像素）：勾第一条绿线 → 浮窗「起点 · 1 条」；第三条显示「终点」，勾上 → 粉色条 x 741–1119、三根小柱（中间一条 947），同刻红线未被连带；打开中间一条把序号改为 2 → 三条标签都变 S2、红线不变，Ctrl+Z 一步全部还原；取消中间一条 → 粉色条断开只剩两端小柱、「2 条」；重新勾上 → 成为新起点；「全部取消」→ 物件行下沿无粉色像素。
- 线上（版本 464e3237，空编辑器）：两条测试绿线勾起点 / 终点 → 粉色条 x 731–845、两端小柱、「2 条」；全部取消后删掉测试线。
- 顺带发现（10-08 本机缓存遗留，**2026-10-09 已修**，见下节）：`useProjectOps.buildRecord` 在谱面没有物件也没有红绿线时返回 null，自动缓存跳过——从空白开始加几条线再全部删掉，本机缓存停在删光前的状态，刷新会被当成「没存到云端的内容」恢复出来。只影响「删到完全空白」的情形。

### 细分线快速加 / 删红绿线 + 标签重叠才分上下（2026-10-09）
- `quickTiming.test.ts` 11 项（最近细分线拾取 / 容差外；用户反馈后容差 5 → 10px、「+」离下边缘 1 → 6px；新线参数：绿线沿用 SV / 音效、对齐物件 ±2ms、当前是红线 → SV 1.0、红线精确时间 + 去掉省略首小节线位、空谱面默认；同类线 ±1ms 去重；`quickTimingState` 红 / 绿分别认、红绿同在两条都报）。
- `timingMarkers.test.ts` 改写排布部分（三行几何居中 15.5 / 7.5 / 23.5 且在半像素；单条正中；红绿同时间上下；绿绿同时间上下；相距 ≥ 9px 各自正中；正中标签宽度止于后面的重叠组）；`helpContent.test.ts` +1（选择节含细分线 / + / − / 红线 / 绿线 / 删）。
- 浏览器实测（MIMI，1400×850）：空细分线停留 → 时间轴下边缘外出现「+」，展开红线 / 绿线，加绿线 = 00:02.011、SV 0.75×、Soft 并自动弹浮窗；单条绿线标签像素校验居中于标签道（9..21，中 15.5）；首物件处红绿同时间上下错开；该处停留 → 「−」，展开「删除红线 / 删除绿线」，删绿线后红线回正中一行，Ctrl+Z 两条复原并重新上下错开。
- 线上（版本 2cd8ad4f，空编辑器默认网格）：细分线停留出「+」→ 加绿线弹浮窗 → 再停留变「−」、菜单只有「删除绿线」→ 删掉后标签消失；未登录、未上云；当时以为只在页内内存，实际本机缓存留下了测试线（见下条「谱面清空后本机缓存不更新」），2026-10-09 已从内置浏览器的本机缓存删除。
- 用户反馈「+ 贴太近、触发范围小」后：本机实测圆钮顶 = 画布底 + 6px，按当前缩放（细分线间距约 20px）线与线之间任意位置都能触发且取最近一条；真实鼠标从时间轴往下经过 6px 间距移到「+」不断、菜单正常展开。

### 细分线层级（2026-10-08，lazer TimelineTickDisplay）
- `grid.test.ts` +3（tickStyle：高度 1 / 0.9 / 0.8 / 0.7 / 0.6、粗细层级、不透明度 0.4–0.8 且越粗越实）。
- 浏览器实测（800×450 1:1 截图 + 像素化放大）：修前 1/2、1/4 线几乎不可见；修后 2.00× 下 1/4、1/8、1/3 各层级（白 / 红 / 蓝 / 黄 / 紫）长短可辨，不压波形与物件。

### 滚轮修饰键 + 循环声道预取 / 精确排程（2026-10-08）
- `grid.test.ts` +5（stepDivisor：上下档 / 两端停住 / 多步 / 非列表值落相邻档）；`wheelSeek.test.ts` +3（routeWheel：Ctrl/Cmd = 细分、Alt 时间轴 = 缩放、中间区 = 音量、其余不处理、无修饰 = 调时间）。
- `sampleCache.test.ts` +6（playLoop when / 淡入从开始时刻、stopAt 未来 / 线性淡出 / 被 stop 覆盖 / 过去即停）；`slideLoop.test.ts` +9（setSliders 预取、窗口外不排、起点精确 when、变速换算、终点预排停止、短于一帧的滑条、暂停覆盖预排、转盘 240ms 预排淡出、解码晚到立即开始）。
- 浏览器实测（MIMI，新加载）：Ctrl+滚轮 8→12→16→12 且拦截页面缩放；时间轴 Alt+滚轮 2.00×→3.64× 不跳时间；中间区 Alt+滚轮弹音量条；普通滚轮调时间；播放前 4 个循环样本已下载；4 条滑条循环与头音 start 时刻差 0.000ms（提前 ~200ms 排程）。

### 音效暂停放完（2026-10-08，ppy PausableSkinnableSound 同规则）
- `sampleCache.test.ts` +3（cancelPending 只取消未出声的单次 voice、循环 voice 不动、未来 voice 走淡出路径）；`scheduler.test.ts` +3
  （pause / seek 只取消未出声的、dispose 全停）；`schedulerDup.test.ts` 断言改为「未出声的停、已出声的放完」，不重复排程保证不变。
- 浏览器实测（MIMI 30s 播放后暂停）：音乐停；已出声 18 个音效零 stop 完整播完；未来已排程 2 个取消。

### 音画同步（2026-10-08 可闻时钟：修网页里物件比音频快几十 ms）
- `heardClock.test.ts` 18 项（暂停 ≡ 原始、起播 / seek 停住等声音、稳态 = raw − 延迟 × rate、实时延迟、暂停不前跳、变速连续、
  延迟跟踪：getOutputTimestamp 外推 / EMA / 回退 base+output / 异常过滤 / 节流 / 图内延迟叠加）；`outputBus.test.ts` +2（主总线延迟离线测量）。
- 浏览器实测（MIMI，Chromium 152）：MP3 起点裁 1105（清零 tag 对照裁 529）→ 解码排除；主总线 4× WaveShaper 离线脉冲延迟 4ms；
  修后稳态 raw − visual = 54.5ms = 跟踪值，与独立 getOutputTimestamp 实测（+4ms 总线）差 ≤1ms；起播停顿 ~54ms 后跟随；暂停零跳动；
  0.5x 变速连续（稳态差 26.3 = 52.6×0.5）。

### 物件美术（2026-10-08 扁平皮肤 + 屏蔽谱面颜色）
- `objectSkin.test.ts`（深核心混色 / 过点浅核心白环 / 环比 approach 粗）；`hitcircleLayers` / `hitExplosion` / `sliderNodes` /
  `sliderArt` / `renderMode` / `objectRowRender` / `numberFont` 改为从皮肤模块推导颜色（环与 approach 同为 combo 色，按线宽区分），
  结构 / 顺序 / 动画断言不变；`editorBeatmap.test.ts`：谱面 [Colours] 不用于显示、数据原样保留。
  TDD 校验：新规格测试在旧实现上 58 项失败，新实现全绿。浏览器实测：`art-probe.html` 多时刻 / 两模式 / 放大截图迭代
  （淡色满填 → 深核心；琥珀核心发浑 → 混色 20% 降到 8%；半透明白球发灰 → 实心白；天蓝与选中蓝撞色 → 翡翠）；
  真实编辑器 MIMI：谱面自带颜色已屏蔽、时间轴同款、全选后选中蓝与各 combo 色可区分。

### 可拆卡片布局（2026-10-08）
- `panelLayout.test.ts`（34 项）：默认布局 = 原布局；关闭 / 重开回原位（停靠与浮窗）；浮出 / 停靠到指定位置 / 跨侧与同侧换位 /
  提到最上层；浮窗钳进容器；拖边改大小（对边不动、最小尺寸、不出容器）；吸附判定（边缘 48px、按中线定插入位置、空侧栏）；
  分隔线比例（总和不变、最小高度）；侧栏宽度钳制；关波形 68px / 重开回原高度 / 高度钳制；拖时间轴下沿（跟手、越过中点关波形）；
  底栏展开判定（底部 56px 展开、上沿 24px 内保持）；持久化往返与坏数据逐项回默认。
- `toolbarLayout.test.ts`：五个菜单含「视图」，视图项与打勾项清单；`hitsoundPanel` / `beatmapSamplesPanel`：容器查询排版断言。
- 浏览器实测（本地开发环境，页内派发真实指针事件 + DOM 测量）：关闭 / 重开、左栏全关编辑区 712→942px、拖出浮窗、吸附提示
  与插入位置、停靠、改大小到最小 / 拖出容器被钳回、分隔线与侧栏宽度、拖出后搜索词与输入框节点保留、刷新后布局还原、
  浮窗拉宽后 Hitsound 三按钮横排 / 音效库树与列表并排、时间轴拖高 / 拖到底关波形 / 双击复原、底栏自动收起展开收回、
  MIMI 全选 301 物件后卡片里开关 Whistle 与撤销正常、关波形后时间轴只剩标签道 + 物件轨。
  注意：内置浏览器面板隐藏时截图常落后一帧、CSS 过渡冻结（取样前 `getAnimations().forEach(a => a.finish())`），
  定时器被节流到约 1s（逐帧 sleep 的脚本会超时，拖动脚本少用 sleep）。

### 数据/工程
- 谱面集难度切换（2026-10-08，对照 lazer 文件 → 切换难度 / 导出谱面包）：`difficultySet.test.ts`
  （按模式分组 + 组内物件数排序、当前 / 非 std 不可点原因、保存时同步当前项、文件表随谱面集、菜单内容含单难度 / 空工程）、
  `difficultySwitch.test.ts`（切走前存档含未保存改动、目标难度文件表换成谱面集的、来回切换不丢改动、不可切 / 存档丢失不动存档）、
  `oszImport.test.ts`（其余难度一并返回：std 解析并同步音频 / 背景名、其他模式保留原文、另一音频的难度不纳入并说明、不同背景随结果）、
  `projectAssets.test.ts`（difficulties store 存取拷贝、背景按文件名取、级联删除、DB_VERSION 3）、
  `oszExport.test.ts`（其余难度入包、合并逐物件引用音效、原文原名写回、不同背景入包 / 缺失跳过、同名去重）。
  浏览器实测 MIMI（2 难度）：先开 Normal → 30s 处切到 Slowly Night 播放位置保留；Slowly Night 全选 W 后不等自动保存立即切走，
  存档含改动、切回仍在；导出 .osz 含两份 .osu + 音频 + 背景，未动的难度 whistle 与原谱一致（155），改过的为 301/301。
- 谱面音效文件表（2026-10-08 自定义音效重做阶段 1）：`beatmapSamples.test.ts`（ppy 命名 /
  LookupNames 查找顺序）、`sampleFileCommands.test.ts`（文件表写入 / 撤销）、
  `sampleResolver.test.ts`（序号查找 0/1/N、内嵌 / 音效库来源、回退不计缺失）、
  `oszImport.test.ts`（包内音效全部内嵌登记、wav > ogg > mp3）、`oszExport.test.ts`（文件表全部
  入包、占名优先、不重复）。浏览器实测：`tmp-phase9/custom-hitsound-test.osz`（MIMI 改绿线序号 2
  + normal/soft/drum-hitnormal2.wav）导入后预取 3 个内嵌文件、whistle/finish/clap 回退默认。
- 谱面音效组面板（阶段 2）：`sampleGroups.test.ts`（分组 / 三态格子 / 使用统计 / 其他文件）、
  `beatmapSamplesPanel.test.ts`（空状态 / 格子试听 / 文件试听与移除）。浏览器实测同上测试包：
  序号 2 · 绿线 49、3 自定义 18 默认、试听三种各发声一次、× 移除后格子回默认、Ctrl+Z 恢复。
- 拖入加入（阶段 3）：`addSample.test.ts`（默认序号递进 / 已用序号 / 命名 / 加入替换撤销 / 拖拽编解码 /
  按文件名预填）、`addSampleDialog.test.ts`（浮窗控件与回调）、`rebindMode.test.ts`（替换模式删除后只剩重绑）。
  浏览器实测：dragstart 数据正确、左侧面板内松开不弹窗、Playfield 上遮罩 + 浮窗预填 Normal·hitclap·1、
  改 Soft 加入 soft-hitclap.wav → 再拖序号递进 2 → 选序号 1 出替换提示。
- 应用到物件（阶段 4）：`sampleIndexOps.test.ts`（插绿线继承属性 / 红线处 SV=1 / 同刻绿线改序号 /
  已是 N 不出撤销步 / 从此处起都改的多选 / 清物件自带序号 / 滑条与转盘查询时刻 / 拖入应用的组与音效）。
  浏览器实测（MIMI）：选圈拖入 hitclap 勾选应用 → clap 开、Additions=Drum、物件处新增序号 1 绿线，
  一次 Ctrl+Z 全部撤销；面板「应用到选中物件」新增 1 条绿线，再按提示「已在使用」不重复插线。
- 红 / 绿线悬停浮窗（阶段 5）：`timingHover.test.ts`（控制条内判定 / 上半红下半绿 / 容差 / 退而命中红线）、
  `timingPointPopover.test.ts`（标题 / 组 / 序号 / 音量 / 拖动事务边界 / 进出回调）。浏览器实测（MIMI）：
  悬停 00:00.485 绿线弹浮窗（0.75× · Soft · 40% · 序号 0）、移入浮窗保持打开；改序号 2 / Drum / 音量
  拖 50→55→60 后面板出现「序号 2 · 绿线 1」；撤销三步（音量整次拖动 1 步）恰好还原，撤销后浮窗关闭。
- 41 张 .osu fixture round-trip、`objectIdCollision.test.ts`（id 跨会话冲突回归）、
  `offsetSemantics.test.ts`（Offset 语义：红线 ↑ 网格后移）、
  `clearEditorData.test.ts`（刷新清 .osz 缓存）、`overviewMapping.test.ts`、
  `soundDataFlow.test.ts`（事件表/节点样本/导出等价全流程）、
  `partEditFlow.test.ts`（直点部位编辑全流程）、`hitsoundPanel.test.ts`（面板结构）。

## 4. 键位表（Shortcut Manager，33 动作）

面板入口：顶部「帮助」菜单 →「快捷键面板」或 Shift+/。面板内可改键（冲突不写入），localStorage `osl-editor-shortcuts` v1 持久化。另：编辑区 Alt+滚轮 = 音量条（不在快捷键面板内，见 AGENTS.md 编辑器布局）。

| 分组 | 动作 → 默认键位 |
| --- | --- |
| 播放 | 播放/暂停 = Space / C；停止 = X；跳到第一个物件 = Z；跳到最后一个物件 = V |
| 音效 | Whistle/Finish/Clap = W/E/R（聚焦滑条身子时 W = 只切本体 whistle / sliderwhistle，E/R 不作用）；SampleSet Auto/Normal/Soft/Drum = Shift+Q/W/E/R；Additions Auto/Normal/Soft/Drum = Alt+Q/W/E/R（与 lazer 一致，2026-10-08）；复制/粘贴 Hitsound = Ctrl+Shift+C/V（F 替换音效 2026-10-08 删除，改为拖入加入谱面音效组）；滑条节点聚焦 = Tab / Shift+Tab；上一个 / 下一个样本点 = Ctrl+Shift+← / →（选中并聚焦该部位） |
| 编辑 | 撤销 = Ctrl+Z；重做 = Ctrl+Y / Ctrl+Shift+Z；保存 = Ctrl+S；全选 = Ctrl+A；复制/剪切/粘贴物件 = Ctrl+C/X/V；复制放置 = Ctrl+D；删除 = Delete/Backspace；取消 = Esc |
| 工具 | 选择 = 1（2026-10-07 圈/滑条/转盘放置工具删除，2/3/4 同步移除） |
| 视图 | 快捷键面板 = Shift+/（?） |

## 5. 已知遗留与限制

### 5.1 后端smoke 186／186及历史验证（2026-10-10）

本地最新安全修复的186／186真实workerd smoke已全部通过，最终范围及实际浏览器核验见§2.7；以下161／161等计数和线上版本均为较早发布轮次的历史证据。

2026-10-10 音效库分类修正新增 9 组检查：真实旧库迁移与完整 0006 新环境迁移；Lasse 普通用户身份、stable 独立官方身份；旧音频地址与新社区地址、HEAD、单文件下载及 ZIP；收藏、统计、标签保留；私有 / 待审 / 下架后的旧别名及索引门禁；普通库编辑、发版本、恢复及重建；保留目录拒绝覆盖；两种存储合并计入配额；共享缓存不绕过权限。

定向回归新增 `tests/cloud/libraryClassification.test.ts`、`tests/cloud/libraryStorage.test.ts`、`tests/editor/soundLibraryPanel.test.ts`，并扩充音效库服务测试。三门槛及后端类型检查通过；**用户明确授权后已于 2026-10-10 部署成功**，提交 `fe0c9e2`，Worker 版本 `f0765081-17ac-461c-97a5-0344e3d0532c`。

本地真实 Worker 应用 0006 成功，浏览器首页显示「Lasse 音效库」与「官方音效库 45」；官方 Normal/hitnormal 末级目录正确列出静态音频与下载地址。只读 API 确认 Lasse 库 ID 1 / is_system=0、独立官方库 ID 2 / is_system=1。本地旧数据有 2448 个文件，与生产截图的 2442 个不同，未修改音频文件数量。
编辑器同样显示「官方音效库 45」，展开社区库后显示「Lasse 音效库（Lasse）」。

**生产实测（2026-10-10，上述部署版本）**：

- API：库 ID 1 为「Lasse 音效库」/ `is_system=0` / 2442 条；库 ID 2 为「官方音效库」/ `is_system=1` / 45 条；`/api/users/896613` 的 `is_system_user=false`。搜索 `hitnormal` 命中 Lasse 与 stable 文件，`official` 分别为 false / true。
- 音频：同一 Lasse 文件的旧 `/sounds/` 与新 `/community/1/` 地址 HEAD 均返回 200 `audio/wav`，Content-Length 均为 83719，ETag 相同；Range `bytes=0-11` 均为 206、`bytes 0-11/83719`，文件头同为 `RIFF…WAVE`。`/community/2/__stable__/normal/hitnormal.wav` 为 200 `audio/wav`，stable 静态 GET 200 且文件头为 `RIFF…WAVE`。旧 `/api/sounds`、`/api/tree` 均为 200，缓存头为 `private, max-age=600`。
- 下载：三个新旧单文件下载地址 HEAD 均为 200 `audio/wav`，带正确的 `Content-Disposition: attachment`。
- 浏览器：首页实际显示「Lasse 音效库」2442 条与「官方音效库」45 条，已保存截图；`/editor` 实际渲染「官方音效库」45 条，展开社区分组后显示「Lasse 音效库（Lasse）」2442 条，继续展开显示两子目录 21 / 2421 条。

2026-10-09 谱面推荐 CSP +1：img-src 含 assets.ppy.sh（谱面封面）、media-src 含 b.ppy.sh（谱面试听）且不放通配——原线上推荐卡片封面被拦、退回渐变，试听无声（自移交基线即缺）。线上版本 630f0ec9 实测封面 400×140 加载、试听元数据 10.1s 可读。
2026-10-08 D1 读取量 +4（线上耗尽免费额度后，见 AGENTS.md）：播放计数存在性检查的查询计划走 idx_library_files_lib_path；
经历全部上传 / 发版本 / 恢复 / 删文件 / 删库 / 恢复备份后文件数缓存与实际一致、列表 file_count 正确；触发器增删 ±1、删库清缓存行；
包内 library_files 排在 libraries 之前的恢复不丢文件行（修前 21 → 0，D1 外键级联）。
2026-10-08 旧 `server/` 退役 +6：原旧测试覆盖、smoke 未覆盖的路由行为——粉丝的建库 / 发版通知、搜索筛选与排序、
整库下载计数与 300MB 上限、allowedFormats / reviewMode=all 生效、后台用户列表搜索分页、日志列表；均未发现移植偏差。
同日 cloud 用 overrides 把 sharp 提到 0.35.5 后 smoke 照常全过。
2026-10-08 每人配额 +4：设置项默认值与范围校验；库数达上限建库 422；存储（含版本快照）达上限时扫描 / 分片 / 建库 / 发版本
均 413、管理员不受限；上传扫描与分片开始计入内容创建限流档。线上版本 b2fd65cd。
2026-10-08 安全自检（SECURITY_SELF_AUDIT.md）：新增「安全自检」断言段 27 条，全部先红后绿——
私有 / 待审 / 下架库的音频流、单文件下载、版本列表、封面、收藏 / 评分 / 评论门禁；「我的收藏」不回显看不到的库；
转载库发版本 / 恢复版本打回待审、原创库在 reviewMode=all 时同样回审、待审不发通知；被暂停账号 8 类写操作 403、
被暂停管理员不能用后台；sort=constructor 等不再 500、D1 内部错误只回通用文案（改表名制造真实故障）；
播放计数校验文件存在且可见、下载只在首段计数；multipart size 必填、谎报 size 按 R2 实际大小拦下；
限流（独立小配额实例：写 / 内容创建 / 播放计数各自 429、各用户独立、GET 不限）；当时会话只存摘要并兼容旧明文就地升级（该兼容已由§2.7本轮修复删除）；
外站 Origin 403；OAuth 回调成功 / 失败都清 state；试听板长度与数量上限；Permissions-Policy；
恢复包任一表非法 → 422 且所有表都不被清空（修前当场复现 comments 被清空）。
线上（版本 22facffa）实测：外站 Origin 403、sort=constructor 200、不存在文件计数 404、Permissions-Policy 在、
生产包 code-path 0、OAuth 回调清 state、写操作 100 次 → 22 次 429、播放计数 160 次 → 恰好 120 放行 40 次 429。

2026-10-08：新增 CSP 断言（script-src 含 `'wasm-unsafe-eval'` 与 `blob:`、不含
`'unsafe-eval'`/`'unsafe-inline'`）——线上原 `script-src 'self'` 拦截 signalsmith-stretch 的
blob: worklet 与 WASM 编译，变速不变调静默回退变调（本地无 CSP 未暴露）；同日再加 connect-src
含 `blob:` 断言——原 `connect-src 'self'` 拦截内嵌音效（blob: ObjectURL）的 fetch，线上 .osz 自带的自定义
音效全部取不到。

移交基线时 80/84，2026-10-07 按用户决策收敛：
- 缺功能 → 补 worker：`GET /api/health`（`{ok:true}`）与 `POST/DELETE /api/files/tag`
  （`cloud/src/social.ts`，逐字移植 server/social.mjs：trim+小写、1–24 字符 422、
  库主/管理员 403、文件不存在 404、每文件 ≤20）。
- worker 有意行为 → 改断言：sounds `Cache-Control` = `public, max-age=86400,
  stale-while-revalidate=604800` + ETag（worker.ts baseHeaders：1 天强缓存 + 7 天 SWR +
  304 revalidate）；OAuth callback 缺 code / state 不符 = 302 `/?login_error=…` 且不发会话
  （auth.ts loginFail：回调地址上渲染错误页会让刷新重放一次性授权码、加重 osu! 429）。

### 5.2 功能遗留
- follow points（同 combo 连接箭头）**不做**（2026-10-07 用户定：音效编辑器不需要；objectRenderer 末尾 TODO 已删）。
- 循环声道已接 sliderslide / sliderwhistle / spinnerspin（2026-10-07）；spinnerbonus（超额转圈奖励音）未接。
- editor 模式大图（6503 物件）真机 Chrome 帧率未系统复测（fps/console/network）。
- 显式云保存、版本历史及离开守卫已完成；本机缓存和链接调取不自动上云。2026-10-11本轮未重新执行生产真实云保存写入核验。

### 5.3 环境/部署

> **2026-10-12覆盖说明**：用户已选择 `hitsoundbox.com` 且已上线，见§2.32。以下eu.org申请及“通过后执行”仅保留历史记录；即使审核通过，也不得自行替换现域，后续换域须用户另行要求。本轮没有撤销或操作eu.org申请。

- 国内可访问域名：2026-10-08 改申请 `soundbox.cn.eu.org`（请求号 `20261008154229-arf-35420`，NS bayan / simone；eu.org 官方建议不直挂 eu.org；旧申请 `soundbox.eu.org`
  请求号 `20261003151652-arf-62056` 仍在排队），通过后按 AGENTS.md「进行中的任务」5 步执行。
- 环境残留已清（2026-10-06）：`osu-oauth.config.json` 经核实本就不在仓库中
  （旧本地服务器时代残留，线上登录无关）；根 `wrangler.jsonc`（脚手架模板
  my-app 残留）已删除。线上登录配置 = `cloud/wrangler.toml`（OSU_CLIENT_ID/
  OSU_REDIRECT_URI）+ Cloudflare secret `OSU_CLIENT_SECRET`，不受影响。

## 6. 归档说明

调查过程文档（结论均以 AGENTS.md 终版为准，不再单独维护）：
`OFFSET_SYNC_AUDIT.md`、`AUDIO_TIMELINE_SYNC_AUDIT.md`（时间模型调查记录）、
`EDITOR_MIGRATION_PLAN.md`（初版迁移方案）、`EDITOR_FEATURE_AUDIT.md`
（Sound Editor 收缩方案执行记录）。
