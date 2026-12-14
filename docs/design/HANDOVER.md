# HANDOVER.md — 项目交接书（2026-10-09）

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

> 写给接手本项目的 AI 编程代理 / 开发者。**先读本文件建立全局，再读 `PROJECT_REQUIREMENTS.md`
> 的需求与协作约束、`AGENTS.md` 的技术细节**，验证状态看 `TEST_REPORT.md`，安全机制看
> `SECURITY_SELF_AUDIT.md`。根目录 `README.md` / `ARCHITECTURE.md`（2026-09-30 写）
> 已过时，不要参考。

## 首页整体显示与试听提速发布（2026-11-05，已上线）

用户明确「都要同时加载，也加快音效播放时的加载速度」，并选择「目录和推荐都准备好后，整页一起显示」。本轮沿用同会话网页发布授权，发布源 74124918cc15c565cf3f4fbd928a8e6406d2b450 已同对象备份私有 origin/master 与 codex/home-ready-audio-speed。Worker 5d82a0e1-2fb4-41b7-b830-429760e31fcb 经 deployment 0a0ceac0-f21c-4778-b798-57117b51e809 于北京时间 2026-11-05 20:33:10 接管100%，正式网站 hitsoundbox.com。

目录与推荐仍并行请求，首次等两者及当前范围文件达到成功／错误终态后整页一起显示；12秒全局兜底也不露半页。同身份后台刷新保留可见页面，身份切换重置，失败可独立重试，当前社区文件等待15秒后显示错误并允许迟到恢复。帮助与教程同步。显式试听并行读取原始音频和波形缓存，可选IndexedDB读取总等待最多100毫秒；慢缓存按未命中继续，迟到结果不覆盖音频。原始Blob播放、波形／归一化算法、音量、鉴权、取消及缓存预算保持，未增加悬停或整库音频预下载。

精确最终298文件／3970项全量测试、完整lint／前端类型、正式build（4015静态／4040 guard）、dry-run及本机Edge17项通过。后端、依赖及部署配置未改，203项workerd沿用相同后端源码的有效证据。本轮实际截图后的原生反馈unanswered如实保留。2026-11-06完成生产49项只读HTTP、29份JS/CSS/PWA资源字节及Edge20项，涵盖三视口整页就绪和PWA v10控制／旧v9清理；12条既有Cloudflare统计CSP／关联失败单列，其余应用异常、普通console、请求失败、业务写和清理错误均0。

真实静音Edge受控A/B各两轮：旧标签页阻塞缓存升级时，点击到playing事件平均3241→333毫秒；正常缓存首次279→280毫秒，重复试听约6毫秒。样本、脚本、浏览器一致，下载人为延迟200毫秒，原始时长及音量保持；这些是本机特定缓存场景测量，不承诺所有网络的固定速度或扬声器可听延迟。

公众日志240→241，旧240条逐项保持；PWA v9→v10。品牌原字节、域名／OAuth、DB／R2、*/15 cron、旧域／preview禁用保持，无迁移命令、生产OAuth完成、上传或云保存。旧dist完整保存在本轮previous-dist（忽略不上传），未混入其他工作区或原生客户端改动。

入口SHA256 E2694663C09A6C72D32E7D27431BC0489A90F79D508F72BFC1B47F3C6EA53ED4。完整证据见 ui-audit/2026-11-05/home-ready-audio-speed/RELEASE.md。

## 首页慢加载修复发布（2026-11-05，已上线）

用户在同会话已授权网页发布后反馈首页看不到内容，随后明确「有了，但是加载很慢」。已作为该次发布的后续修复上线，发布源 0cf425d0afa444dcb70132299311fdb67e7bd33d 已同对象备份私有 origin/master 与 codex/home-loading-fix。Worker 8eae2872-b42f-46ed-8b03-565247c80cd6 经 deployment 3d8db2c3-2d80-449c-872d-90ed1d75bff8 于北京时间 2026-11-05 19:51:29 接管100%，正式网站 hitsoundbox.com。

首页不再等目录选择即可显示45条本地官方音效，音频仍仅在显式试听时读取；社区库和推荐各自显示加载／错误／独立重试，真实空结果才显示无推荐。两类元数据GET有15秒取消超时，不重放写操作；账号／范围／请求代次隔离保持，并修复库写入失效后的加载状态悬挂。GET/HEAD推荐和健康检查跳过不相关文件计数／分类／版本初始化，推荐comment兼容、鉴权／限流／安全头和其他路由门槛保持。

精确最终295文件／3942项全量测试、完整lint／前后端类型、正式build（4015静态／4040 guard）、真实workerd203/203和本机Edge15项通过。最后显示弹窗unanswered保持原记录，不冒充Yes；本轮上线依据为同会话网页发布及紧接着的加载问题修复。生产49项只读HTTP、29份JS/CSS/PWA资源字节及Edge17项通过，明确检查45条官方音效、真实社区库和推荐均出现。12条既有Cloudflare统计CSP／关联失败单列；应用异常、普通console、其余请求失败、业务写和清理错误均0。

公众日志239→240、旧239条完整；PWA v8→v9，控制及旧v8清理已实测。品牌、依赖、部署配置和DB/R2/OAuth／*/15 cron／旧域及preview禁用保持。无数据库迁移命令、生产OAuth完成、上传或云保存。本工作区旧dist完整保存于本轮previous-dist（忽略不上传）；未改其他工作区产品或原生客户端。真实网络与静态资源TTFB会波动，本轮不承诺固定加载秒数。

入口SHA256 E0398A76301E0D0B1219DD848B2ABA767FE0EBD1978ECAE99416315D4052EB13。完整记录见 ui-audit/2026-11-05/home-loading-fix/RELEASE.md。

## 首页介绍区删除发布（2026-11-05，已上线）

用户在本机删除效果验收后明确「发布网页」，本轮独立授权。发布源 0bb8ef701761bec94b02aca2e491394979a2b82f 已同对象备份私有 origin/master 与 codex/remove-home-intro-release。Worker 33e56b7f-e163-4a34-b416-f113fbf10b81 经 deployment 759120f0-c966-4b99-b495-e310efc0b85c 于北京时间 2026-11-05 19:16:37 接管 100%，正式网站 hitsoundbox.com。此前 acceptance.json 的未发布状态作为历史保留。

首页整块介绍（小字、大标题、说明及本区「打开编辑器」按钮）已删除，首页直接从搜索框开始。顶部常规编辑器入口、目录抽屉、玩家推荐及品牌保持；音效库标题使用 h1。公众日志 238→239，旧 238 条完整；PWA v7→v8。

精确发布树 293 文件／3895 项全量测试首跑通过，完整 lint、前后端类型、正式构建（4015 静态／4040 guard）、dry-run 和本机 Edge 14 项通过。生产 49 项只读 HTTP、29 份 JS/CSS/PWA 静态资源字节及 Edge 14 项通过，PWA v8 控制和 v7 缓存清理已实测。12 条既有 Cloudflare 统计 CSP／关联失败单列；应用异常、普通 console、其余请求失败、业务写和清理错误均 0。入口 SHA256 F2082E53079B114386CAEB7B1A2CBA19BEC4C842DCD8F81A2BEE6DF0BA0AE023。

后端、依赖及部署配置未改，203 项 workerd 沿用相同后端源码的有效证据；没有迁移、生产 OAuth 完成、上传或云保存。域名／OAuth、DB／R2、*/15 cron、旧域／preview 禁用保持。主目录 HEAD、索引、4799 份已登记产品／dist 状态及旧发布预览 dist 校验保持；主目录仍是混合旧版本，不得直接部署。今天尚未上线的谱面搜索和原生工作保持。

完整证据见 ui-audit/2026-11-05/remove-home-intro-release/RELEASE.md。

## 网页目录溢出修复发布（2026-11-01，已授权上线）

用户在本机原生验收 Yes 后明确「发布」，本轮独立授权。发布源 e4f4c5b55a4d8559c8d3dcc16ffe0a0571f8f59d 已同对象备份私有 origin/master 与 codex/web-library-overflow-release。Worker 8a2a1353-a9c5-417e-abd2-35137d49a600 经 deployment 0cee9f83-eb33-4d93-85d8-fa78f7c967ef 于北京时间 2026-11-01 22:51:55 接管 100%，正式网站 hitsoundbox.com。历史本机验收记录中的未发布／deploymentAuthorizedByChat:false 保留为当时状态，由本轮独立授权覆盖。

展开目录后网格自动行撑大、目录／文件面板覆盖玩家推荐区的问题已修复：限定可收缩的网格行，内容在面板内部滚动；手机目录抽屉保持。公众日志 237→238，旧 237 条逐项完整；PWA v6→v7。原 Logo、字标、favicon、官方库徽章与 PWA 图标保持。

本轮精确发布源码 293 文件／3895 项首跑全过，完整 lint、前后端类型、正式构建（4015 静态／4040 guard）、dry-run 与本机 Edge 16 组通过。后端、依赖和部署配置未改，203 项 workerd 复用同源码有效证据。生产 49 项只读 HTTP、29 份静态资源字节比对、Edge 16 组全部通过；10 条既有 Cloudflare 统计 CSP 单列，应用异常／普通 console／其余请求失败／业务写均为 0。真实生产读取及音频加载已使用，播放统计在浏览器本机模拟。

无迁移、生产 OAuth 完成、上传或云保存。域名／OAuth、DB／R2、*/15 cron、旧域及预览禁用保持。原工作区 HEAD／索引／根 dist、其他工作、旧预览及历史验收保持。原混合目录产品仍早于当前线上版本（日志 233／PWA v4），本轮只定向同步已验收 CSS、交接与审计记录；不得从该混合目录直接发布。

完整记录见 ui-audit/2026-11-01/web-library-overflow-release/RELEASE.md。

## 首页 UI 发布（2026-10-29，已授权上线）

用户明确「发布，但不影响目前的网站logo图标，只发布UI」，本轮原生界面验收于北京时间 2026-10-29 23:28:11 返回 6／Yes。发布源 5cfa4c02dac8cfbefc9cdbe4ce92a3d370c39b80 已同对象备份私有 origin/master 与 codex/home-ui-release。Worker d0e62b94-e697-41c1-b3a3-dc0e96c0e373 经 deployment c215900c-a818-4e96-ae45-762b44e812be 于北京时间 2026-10-29 23:30:27 接管 100%，正式站 hitsoundbox.com。

上线首页精简介绍、全宽搜索、独立目录／列表面板、手机目录抽屉及推荐卡片视觉。保持被删除的大图和「浏览音效」入口不出现，原声波 Logo、字标、favicon、官方库徽章和 PWA 图标保持原字节／原图形。复用原搜索、目录数据、排序、播放、收藏、下载、个人主页和编辑器链路；帮助／引导同步。公众日志 236→237，旧条目完整；PWA v5→v6。

精确 293 文件／3895 测试、完整 lint、前后端类型、正式 build（4015 静态／4040 guard）、dry-run 和本机 Edge 12 组通过。生产 49 HTTP、29 资源字节与 Edge 12 组通过；6 条既有统计 CSP 单列，其余页面异常／普通 console／资源失败／业务写 0。测试触发的播放统计在浏览器本机模拟，无生产写入。品牌文件和生产图标逐项哈希一致。后端／依赖／部署配置未改，203 workerd 沿用同源码有效证据；无迁移或生产 OAuth 完成、上传、云保存。

原工作区 HEAD／索引／根 dist、其它工作和旧预览保持。独立发布源码及完整证据保留于发布分支，本轮交接与证据定向同步原工作区；不从混合目录部署。完整见 TEST_REPORT §2.99 与 ui-audit/2026-10-29/home-ui-release/RELEASE.md。

## 编辑器修正与统一标识发布（2026-10-29，已授权上线）

用户在两轮本机验收 Yes 后明确「发布」，本轮聊天独立授权。发布源 f548934d9d258dc2bc2ef0e608f7b8a5ac13d54a 已按同一 Git 对象备份私有 origin/master 与 codex/editor-ui-release。Worker 4e750309-fc9b-489a-9e55-f2af8bb2569e 经 deployment 5e4d2503-9a4a-4e5d-9d5e-59f770e3f8df 于北京时间 2026-10-29 17:45:33 接管 100%，正式站 hitsoundbox.com。

上线难度／视图菜单跟随实际入口、移除左上角重复难度、返回原站内页面并保留筛选／滚动、链接框单层高亮、引导进度／操作分行、仅首页／工坊／日志的导航、全站共用声波 Logo／字标／标签与应用图标，以及官方音效库徽章。补齐 320px 匿名管理页登录入口留白。原快捷键、离开守卫与草稿语义保持。

精确发布包 293／3895、完整 lint、前后端类型、正式 build（4015 静态／4040 guard）、dry-run 和本机 Edge 14 组通过。生产 49 HTTP、29 份资源字节与匿名 Edge 15 组通过，涵盖菜单／返回／导出字节／刷新、七页三视口标识、匿名登录、PWA v4→v5 旧缓存清理和引导分行。32 条既有统计 CSP 单列，其余页面异常／console／站外请求／业务写均 0。

公众日志 233→236，旧 233 条逐项保持；17:33:51 是文案记录时间，不是部署时刻。PWA v4→v5。后端／依赖／部署配置未改，203 workerd 沿用相同源码有效证据；无迁移或生产 OAuth 完成、上传、云保存。域名／OAuth、DB／R2、*/15 cron 与旧域／预览禁用保持。原混合目录 HEAD／索引／dist、主发布工作树根 dist、旧预览与草稿保持。

见 TEST_REPORT §2.98 和 ui-audit/2026-10-29/editor-followups-release/RELEASE.md；原生验收原件及历史未发布记录不改写。

## 引导排版、导航精简与统一标识（2026-10-29，本机已验收，未发布）

实际截图展示后，原生弹窗于北京时间 2026-10-29 17:22:12 返回 6／Yes，已验收本轮四项修正，不含发布授权。入口 SHA256 4BD4D477A2E88998C0052034DBDA90F990F61563AA892E91FC29E315D4DD0553。

用户追加引导圆点与跳过重叠、精简编辑器导航（最后更正为「首页」）、全站采用编辑器 Logo（含标签图标），以及改进官方音效库头像。进度／操作分两排，圆点可换行并显示步骤数；前后步、跳过、完成与键盘保留。导航仅有首页／音效工坊／更新日志，帮助与教程同步。

新增共享 BrandLogo，公共导航与编辑器采用相同粉色 AudioLines 声波与 HitsoundBox 字标，路由标题、初始标题、应用名称和日志页落款同步。标签 SVG、192／512 PNG 同源矢量，PWA 缓存 v4→v5，标签链接带版本。官方库为深紫灰／浅粉声波徽章，保留 /osu-cookie.svg 兼容路径。窄屏保留图形并调整横向留白，导航／上传／账号／匿名登录入口完整。

293 文件／3895 项完整单测、完整 lint、前端 app／node 类型与独立正式 build 通过（4015 静态／4040 guard）。Edge 引导／导航 9 组通过：1440／320 鼠标、390／320 触屏、编辑器全 13 步、四页共用引导与三项导航。之后仅调公共顶栏窄屏 CSS 并重建，最终品牌 5 组通过，覆盖七页 × 三视口、320 匿名登录与真实 PWA v5 激活控制。应用异常／console／站外请求／业务写为 0；测试框架主动阻止 SW 的提示单列。

同一预览 http://127.0.0.1:63627/editor 已更新，入口及 6 份品牌／PWA 资源与 build-final 字节一致，保留相同 origin 草稿。原五项修正、旧构建和验收保持；HEAD／索引、根 dist、原混合工作区与其他旧预览未改。未提交／推送／发布，无后端／依赖／部署配置或迁移变化。线上仍为 18f4bf05-32e8-4d7a-b5da-843e1cbee2f6／PWA v4，公众日志 233 未变。

证据见 ui-audit/2026-10-29/editor-tutorial-navigation/VERIFICATION.md、source-manifest.json、browser03/result.json、brand-browser06/result.json 与 acceptance.json。

## 编辑器菜单、导航与焦点修正（2026-10-29，本机已验收，未发布）

实际截图展示后，原生弹窗于北京时间 2026-10-29 16:46:30 返回 6／Yes，明确验收本轮五项修正；不含发布授权。入口 SHA256 A56AECD2AB561217D2C59FC4EA96E31E1D78AD6885A3C6524DCA05BA9E02C5D3。

按用户连续反馈修正难度／视图弹层、主页入口、返回来源和链接高亮：左上角重复难度菜单移除，当前难度点击及 Ctrl+O 均锚定当前难度按钮；右侧布局与左侧视图分别锚定实际点击处，窗口／触屏视口变化时跟随。主页使用既有首页导航并清空筛选；返回使用进入编辑器时记录的站内历史，保留查询、筛选和滚动位置，先过离开守卫，再消费一次已确认历史返回，直接打开无来源则回首页。链接框仅由外容器绘制品牌粉高亮。帮助、教程与 UI 说明同步。

本轮 293 文件／3895 项全量单测通过；随后 ref 接线与回焦回调的 lint 修订后，相关 7 文件／190 项、完整 lint、前端 app／node 类型和最终独立正式 build 通过（4015 静态／4040 guard）。最终包真实 Edge 新增需求 9 组及模块／原交互 8 组通过；本轮前一候选包原编辑功能另 9 组通过。最终 17 组异常／console／外部请求／业务写均 0，涵盖取消离开、只提示一次、前进／刷新后草稿导出字节、来源 URL／筛选／滚动、工坊、直接打开、320／390 触屏。

仅修改当前 codex/editor-ui-release 工作树；HEAD／索引未改，未提交、推送或发布。根 dist、原混合工作区、旧预览与用户草稿保持。后端／依赖／部署配置未改，未重跑 workerd 或生产检查。线上仍是上一轮 18f4bf05-32e8-4d7a-b5da-843e1cbee2f6；PWA v4、公开日志 233 保持。

预览 http://127.0.0.1:63627/editor ，HTTP 200 且入口与本轮构建字节相同。证据见 ui-audit/2026-10-29/editor-ui-followups/VERIFICATION.md、source-manifest.json、focused05/result.json、modules02/result.json 与 acceptance.json。

## 编辑器统一配色、模块化界面与导航发布（2026-10-29，已授权上线）

用户在配色修订后明确「发布」，独立授权本次上线；下方未发布状态为历史，原生 unanswered 不改写。独立 codex/editor-ui-release 发布源 8dd7c287a8b614bc8949cd13d1cddf7773cf73e6 已按同一 Git 对象备份私有 origin/master 与发布分支。Worker 18f4bf05-32e8-4d7a-b5da-843e1cbee2f6 于北京时间 2026-10-29 15:30:15 接管 100%，正式网站 hitsoundbox.com。

上线项目统一的紫灰／品牌粉配色、模块化展示、可停靠／浮动／缩放面板、工坊／更新日志导航、Ctrl+O 难度菜单，以及当前预览已有的音效影响预览、本机／云端结果和撤销名称。原整曲循环保留，已取消的片段循环、提前一拍与实际音效详情不恢复。

精确包 292 文件／3884 项、完整 lint、前后端类型、正式 build（4015 静态／4040 guard）、dry-run 和本机 Edge 19 组通过。生产 47 HTTP、27 份静态资源字节及 Edge 10 组通过；5 条既有统计 CSP 单列，其余页面异常／console／业务写 0。导航返回和刷新后修改字节保持、320／390 触屏、面板与 PWA v4 已实测。

公众日志 230→233，旧 230 条完整；PWA v3→v4。无后端／依赖／部署配置变化或迁移，203 workerd 沿用相同源码有效证据；无生产 OAuth 完成、上传或云保存。域名／OAuth、DB／R2、*/15 cron 和旧域／预览禁用保持。原目录 HEAD／索引／根 dist、其它工作、旧预览和草稿保持；仅定向同步发布配套与交接。

详见 TEST_REPORT §2.95 与 ui-audit/2026-10-29/editor-ui-redesign/release/RELEASE.md。

## 编辑器配色与全站统一（2026-10-29，本机完成，未发布）

最终实图后的原生 60 秒弹窗于北京时间 15:08:18 返回 -1／unanswered，保持待验收，不授权发布。

用户追加全站配色协调要求，现改用首页／更新日志的紫灰中性色与品牌粉 #FF66AB，播放／循环／选择统一粉色。仅 CSS 与 Figma 颜色变化，原模块化布局和导航保持。独立 build、lint、Edge 8 组及实际跨页色值／对比度检查通过；单测／类型沿用上一轮。预览仍为 52742/editor，入口 `78859777…`。Figma 就地更新并导出新 `color-alignment/HitsoundBox-editor-ui-brand.fig`，云同步未确认。验收独立记录；未发布，详见 TEST_REPORT §2.94 和 `ui-audit/2026-10-29/editor-ui-redesign/color-alignment/VERIFICATION.md`。

## 模块化编辑器 UI 与站内导航（2026-10-29，本机完成，未发布）

最终实图展示后的原生 60 秒弹窗于北京时间 14:50:49 返回 -1／unanswered，保持待验收，不继承历史 Yes，不授权发布。

`src/editor/ui/` 管理新的石墨灰／玫瑰／薄荷色主题、模式身份、播放条、面板标题和站内导航。原有功能及可停靠／浮动／缩放／关闭恢复机制保留。品牌导航新增音效工坊和更新日志入口，沿用未保存离开守卫，返回／刷新保留修改；教程与帮助同步。292／3884、lint、app／node 类型、独立 build／4040 guard 和 Edge 9＋8 组通过。预览 52742/editor，入口 `C27396C9…`；未提交、推送或发布，旧预览／根 dist／其他工作保持。原生验收独立记录于本轮 acceptance.json。

Figma 原生设计已创建 5 个状态、19 组件、18 变量；远端文件 `Z4DXuzpgsGVVtxP4WenGGm` 云同步尚未确认（桌面 reconnect 提示），已保存完整本地 `.fig` 副本。交付、源码分层和失败迭代见 `ui-audit/2026-10-29/editor-ui-redesign/VERIFICATION.md`、TEST_REPORT §2.93。

## Ctrl+O 难度菜单与移除片段循环（2026-10-29，本机已验收，未发布）

最终实图原生验收于北京时间 13:55:25 返回 6／Yes，已确认本轮效果和整曲循环保留范围，不含发布授权。

已取消新增选区／A-B 循环和提前一拍，恢复原整曲循环；Ctrl+O 打开原难度菜单，方向键／回车／Esc 可用，支持改键且保留当前修改。范围预览、保存状态、撤销名称保持，音效详情仍移除。292／3884 与最终 149 项定向、lint／前端类型／独立 build／4040 guard、Edge 九组通过。预览 52715/editor，入口 SHA256 `41CD6C47…`；本轮截图与验收记录单列，不继承前一版 Yes。未发布，其他改动、根 dist、旧构建与历史验收保留。详见 TEST_REPORT §2.92 和 `ui-audit/2026-10-29/editor-usability/difficulty-shortcut/VERIFICATION.md`。

## 编辑器移除实际音效详情（2026-10-29，本机已验收，未发布）

用户最新取消可展开的实际音效详情；入口及专属实现、帮助／教程、四项专用测试已清理，其余四项改进保持。292／3890、lint、前端类型、独立 build／4040 guard 和 Edge 8 组通过。新实图原生验收于北京时间 13:37:51 返回 6／Yes，入口 SHA256 `DAEB2F1F…`；预览 http://127.0.0.1:52715/editor 。未发布，前一版 unanswered 和构建保留。详见 TEST_REPORT §2.91 与 `ui-audit/2026-10-29/editor-usability/no-sound-details/VERIFICATION.md`。

## 编辑器易用性五项（2026-10-29，本机完成，待验收，未发布）

按用户确认完成绿线序号影响预览、选区／A-B 循环与提前一拍、常驻难度及本机／云端结果、实际音效详情和撤销／重做名称，帮助／引导配套。292／3894、lint、前后端类型、独立正式构建／4040 guard、最终 Edge 8 组通过，最后手机排版定向 33 项通过。云端验证仅本机模拟，无生产写或部署。HEAD／索引／根 dist／其它工作和旧预览保留；预览 http://127.0.0.1:52715/editor 。见 TEST_REPORT §2.90 和 `ui-audit/2026-10-29/editor-usability/VERIFICATION.md`；原生验收以该目录 `acceptance.json` 为准，不继承历史 Yes 或发布授权。

最终实图展示后，原生 60 秒验收未答复（北京时间 12:15:54，-1／unanswered），保持待验收，不视为发布授权。

## 推荐人主页入口发布（2026-10-29，已授权上线）

用户在原生验收 Yes 后明确「发布」，授权单独记录。独立 codex/recommendation-profile-release 发布源 442bc6567feefdf02e85662fc1821cd942faba24 已按同一 Git 对象备份私有 origin/master 与发布分支。Worker cba8f0ff-ea43-45dd-963c-71622c5182a3 于北京时间 2026-10-29 10:55:43 接管 100%，正式网站 hitsoundbox.com。

首页及旧版推荐卡片的头像／名字可进入对应站内玩家主页，后端列表与单条读取补齐 owner_osu_id，旧响应缺失则仅展示；帮助／引导同步。PWA v2→v3，公众日志 229→230，旧条目完整保持。精确发布包 291／3872、完整 lint／前后端类型／build／4040 guard／dry-run 和本机 Edge 12 组通过；后端 73 份源码／配置与已通过 203 项 workerd 的实施树一致，复用有效证据。生产 47 HTTP、27 份静态字节及 Edge 12 组通过；5 条既有统计 CSP 单列，其余页面异常／console／业务写 0。首轮功能操作全过，最终断言因核验脚本在 about:blank 读取 localStorage 失败；独立复现、只修脚本后通过，失败证据保留。

无迁移、生产 OAuth 完成或业务写入。域名／OAuth、DB／R2、*/15 cron 及旧域／预览禁用保持。原工作区 HEAD／索引／dist、旧预览及用户草稿保持；仅同步本轮发布配套与交接。详见 TEST_REPORT §2.89 与 ui-audit/2026-10-29/recommendation-profile-release/RELEASE.md。

## 推荐人主页入口（2026-10-29，本机已验收，未发布）

首页／旧版推荐卡头像与名字可打开对应站内玩家主页；后端列表及单条读取新增 `owner_osu_id`，不误用内部 `user_id`，旧响应缺失则仅展示。键盘、新标签、触屏、原收藏与试听保持，帮助／引导同步。291／3872、完整 lint／前后端类型／独立正式 build、workerd 203／203 与 Edge 10 组通过；首轮本机回环受限记录保留。实图展示后原生弹窗于北京时间 10:41:10 返回 6／Yes，预览 63007，验收入口 SHA256 `30c0e1a1…`。未提交／推送／发布，原 HEAD／索引／dist 与其它业务改动保持。详见 TEST_REPORT §2.88 与 `ui-audit/2026-10-29/recommendation-profile-links/VERIFICATION.md`；验收状态单列 `acceptance.json`。

## 五项审查修复与页面加载恢复发布（2026-10-29，已授权上线）

用户在本机修复交付后明确「发布」，授权单独留档，原生 unanswered 保持。独立 codex/project-fixes-release 源 e70d09a7b753cd53520583a176b7b601390c46f6 已按同一对象备份私有 origin/master 与发布分支。Worker c83bb15a-ca29-461f-ad00-90f476c22bdd 于北京时间 2026-10-29 10:20:32 接管 100%，hitsoundbox.com、OAuth、DB/R2 绑定、*/15 cron 及旧域／预览禁用配置保持。

上线工坊结构撤销保留调音、跨页库导航、筛选搜索恢复、缺失音频 ZIP 中断与错误回退组件修复，并包含已核验页面分包恢复。PWA v1→v2；公众日志 226→229，旧内容逐项保持，10:07:26 为记录时间。精确树 290／3866、lint／类型／build／4040 guard／dry-run 与本机 Edge 12 组通过；后端沿用本轮相同源码的 203 workerd 结果。生产 42 HTTP、27 资源字节与匿名 Edge 10 组首跑通过；6 条既有统计 CSP 单列，其它异常／console／业务写 0。无生产登录、OAuth 完成、业务写探测或迁移。原工作区 HEAD、索引、dist、旧预览和草稿保持。见 TEST_REPORT §2.87 与 ui-audit/2026-10-29/project-release/RELEASE.md。

## 当前项目五项审查问题修复（2026-10-29，本机完成，未发布）

用户明确「修正」，当前 `devin/chunk-load-recovery` 工作区已修复工坊结构撤销丢调音、跨页库导航范围被重置、带筛选搜索深链不发请求、ZIP 缺音频仍成功及错误回退组件 lint 错误；保留原分包恢复改动。290／3866、完整 lint／前后端类型／build／4040 guard、203 workerd 与 Edge 11 组通过；失败检查过程如实保留。根 dist、旧预览、草稿和发布配置不动，未提交／推送／部署。详见 TEST_REPORT §2.86 与 `ui-audit/2026-10-29/project-fixes/VERIFICATION.md`；本轮验收另记 `acceptance.json`。

## 易用性与功能建议发布（2026-10-23，已授权上线）

用户明确「发布」，并说明「语言不要管」：本轮除英文／多语言外的建议全部上线。发布源 `pi/usability-batch1` `3fd9cf8`（`11bc812`、`1576137`、`9b713b1`、`962515d`、`cbb9781`、`3fd9cf8`），补丁 `50ee21d`；已同对象推送 Private `origin/master` 与 `origin/pi/usability-batch1`。Worker `osu-sound-library` 主版本 `21fb23b5-0ac4-42fa-bae9-b226c5ea74d2`，deployment `2026-10-23T11:29:21.469Z`（北京时间 19:29:21）；补丁版本 `66ba07f0-0251-4f51-90c9-3028ee96db86`，deployment `2026-10-23T11:41:17.911Z`（19:41:17）；教程修复版本 `a51d1851-8664-4aa5-a9bd-4b7fd39803e6`，deployment `2026-10-23T12:01:35.919Z`（20:01:35）接管 100%；`hitsoundbox.com`、旧域 404、`*/15` cron 保持，上一版本 `cfdc321f-71d9-4215-94ff-4b0a32b44528`。

上线：库详情／评分评论回复／整库 ZIP；搜索分词、路径与文件标签、时长／库标签筛选、50 条加载更多；库／目录／搜索／筛选深链与复制链接；文件标签；列表时长／排序／`/`／Ctrl+K／上下键；编辑器「+」与本机音效导入；工坊 5 步引导、结构撤销与换序；库主单文件替换／重命名／追加／删除；PWA manifest／图标／壳缓存。英文／多语言明确未做。

最终 `883b999`：286 文件／3842 项、ESLint、前后端类型、正式 build（4015 静态／4040 guard）、workerd smoke 203／203。生产 index 与 dist SHA 一致（最终 `b3f038b4…`），27／27 JS/CSS/PWA 字节一致；补丁修复深色页排序菜单可读性（`color-scheme: dark`）和教程不自动滚动（未裁切留白判定、高目标顶部对齐）；只读 HTTP 与匿名 Edge 首页／目录／详情／搜索／日志／PWA／编辑器／工坊通过；应用异常／业务写 0；既有 Cloudflare Insights 统计 CSP 单列。无生产 OAuth 完成、上传、评分／评论／云保存写入或迁移。搜索仍 50+ 不 COUNT；单文件维护大库受 50MiB 双倍空间限制；回退优先前向，不能把新 PWA 静态与旧 Worker 混用。详见 TEST_REPORT §2.85 与 `ui-audit/2026-10-23/usability-release/RELEASE.md`。

## 网格与快捷键发布（2026-10-22，已授权上线）

用户最新明确发布，覆盖网格／左侧与菜单开关／G大小／Shift+G开关及可改键，不改写历史原生unanswered。独立pi/editor-position-grid源91791f7已同Git对象备份Private，Worker b7206536-c519-4020-96f3-e3f53755be8d于北京时间22:47:36接管100%。269／3729、完整检查／dry-run、本机与生产Edge各十四组通过，58项只读HTTP／24资源直接字节一致首跑通过；5统计CSP＋5关联失败单列，其它异常／console／资源失败／业务写0。日志218→219旧内容保持，时间为文案记录。无后端／配置／依赖／采样改动及生产OAuth／上传／云保存／迁移。主目录原引用／索引／dist、其它工作与旧预览／草稿保持；不能回退不认识新封面／schema3／GC／pin／维护身份保护的旧Worker。见TEST_REPORT §2.84和本轮RELEASE.md；下方未发布仅历史。

## 编辑器位置网格（2026-10-22，本机完成，待验收，未发布）

最新用户要求增加网格开关快捷键：默认Shift+G，可改键，G大小和Ctrl+G保持；侧栏／菜单／键位提示同步。269／3729、完整ESLint／build与Edge十二组首跑通过，真实改键／恢复及输入／弹窗／长按隔离核验。实图展示后独立原生60秒未答复，未验收／不发布。见本轮`TOGGLE_SHORTCUT.md`；56970刷新可试，主目录dist与其它工作不动。

最新按用户要求将网格开关做到左侧图标栏：物件模式New Combo下方，粉色为开，菜单同步、G保持；新增按钮局部保留Space／Enter点击，既有快捷键不动。269／3728、完整ESLint／build及Edge十一组通过，实际图展示后原生60秒未答复，未验收／未发布。主目录只同步两份源码，56970刷新可试；详见本轮`SIDEBAR_TOGGLE.md`。

最新追加：用户要求G快速切换网格大小，已接入现有可改键系统，菜单与G共用循环4／8／16／32，输入／弹窗和长按保护保持，Ctrl+G不变。最终269／3728、完整ESLint／build与Edge十组通过；实际图展示后独立原生60秒未答复，仍待验收／未发布。预览56970刷新可用；见本轮`G_SHORTCUT.md`，下文3726／九组是初版。

用户明确change实施、参考ppy加网格及开关、不发布。独立pi/editor-position-grid基于414fd12；方形网格中心原点、物件模式可见／吸附，默认关／16，功能菜单4／8／16／32循环。附近物件优先，多选保留相对位置，放置／拖动／滑条锚点接入；音效专注和原撤销／取消保持。设置只在本机，不改谱面或云数据，不做距离／三角／圆／旋转网格。

269／3726、完整ESLint、正式build／4011静态／4037guard及Edge九组通过；实际图展示后原生120秒unanswered，未验收。预览http://127.0.0.1:56970/editor，仅本机匿名API，无生产业务写／OAuth。主目录定向同步9份源码／测试，原引用／索引、其它工作、旧预览／草稿与dist不动。未提交／推送／发布，公众日志218保持。详见TEST_REPORT §2.83及`ui-audit/2026-10-22/editor-position-grid/VERIFICATION.md`，含ppy来源与首轮失败记录。

## 全面审查修复与书签选择保持（2026-10-22，已上线）

用户本轮明确修复后发布并再次发布；驱动丢失造成的卡住按用户更正排除，不改原第6项恢复逻辑。其余16项及新增书签胶囊保持已上线。胶囊打开后点选／长按／Ctrl多选／持续框选均保留，只有正常空白单击收起，取消／捕获丢失不补点击；可将选中物件绑定进书签，X／Esc保持。

独立pi/project-audit-fixes基于Private a9d200c，源2d43011同对象备份Private。Worker8e1af93e-2f66-460e-9d7c-fc52b3faf5e4于北京时间2026-10-22 00:53:20接管100%。精确268／3714、完整ESLint／类型／build／4011静态／4037guard／dry-run与203workerd通过；3路复审后7个遗漏分支已补齐并复核OK，实际桌面／触摸图原生Yes独立留档。

生产88项HTTP／24哈希、匿名编辑器9＋工坊8组通过；部署包上API全本机模拟的书签／CDP触摸／登出迟到结果／后台筛选8组也过，不冒充生产云写。9统计CSP单列，普通异常／console／业务写0；日志214→218旧内容不变。新封面不可变UUID命名且旧名字兼容；回退保留此兼容、schema3、工坊GC、地图pin及维护身份保护。无手工迁移、生产OAuth／上传／云保存／删除，配置／采样／依赖及域名禁用／cron保持。

原目录按基线逐文件定向同步，旧引用／索引、其它工作、用户草稿及8849／65082预览不动，不从混合目录发布或重建其dist。新隔离预览http://127.0.0.1:65039/editor。完整证据和失败边界见TEST_REPORT §2.82与ui-audit/2026-10-21/project-audit-fixes/RELEASE.md。

## 时间拖动与最近谱面保留发布（2026-10-17，已上线）

用户本轮明确「发布」，独立聊天授权不改写原生unanswered。发布源35ab70b0c4c38563cfd7d342e4517235e972cc79同对象备份Private；Worker1698cbc6-5547-4ad9-93b0-3de99bf1ea9b于北京时间10:00:42接管100%。物件轨细分时间拖动／单步撤销、站内离页仅保留本机／返回及刷新恢复当前谱面和未保存内容均上线。

精确265／3678、完整ESLint／类型／正式build／4011静态／4037guard／dry-run通过。生产88项HTTP／24哈希与桌面9＋CDP触屏9＋工坊8组首跑通过；8条既有统计CSP及8关联失败单列，普通异常／console／非统计失败／业务写0。同步状态分支只在匿名浏览器本机置标，不代表生产账号云保存。日志212→214，旧212完整；后端／配置／依赖／正式采样及工坊实现无变化，202workerd复用上一包有效证据。

主目录引用／索引、其它在途、旧预览／草稿保持；只同步公众日志／对应测试和交接，不重建主目录dist或从混合目录发布。保留8857／四类采样、schema3／GC／地图pin与维护恢复身份保护。见TEST_REPORT §2.81与timeline-object-time/RELEASE.md。

## 物件轨时间拖动与离页保留（历史本机验证，后随§2.81发布）

用户要求物件轨拖动改时间细分位置，并补充不保存离页再返回仍保留最后看的图。独立pi/timeline-object-time基于最新eaf7212；时间拖动仅物件模式，按当前细分吸附并保留抓取偏移、多选同差平移、转盘头尾同移、滑条尾折返优先。预览不写模型／音频，松手一步历史，同刻原顺序可撤销，取消／失焦／输入或模型变化不提交。

最后打开的本机副本即使已同步云端也不删；其它已同步旧缓存仍清理，草稿不删除。「仅保留本机」等暂存成功后站内离页，返回／刷新恢复未保存内容且仍置脏，不推进保存点或自动上云；替换收到地图／公开讨论图的放弃语义不改。可选本机unsavedChanges兼容旧缓存，无DB／云schema变化。此新需求覆盖历史当前图同步后即清理及站内不保存回退规则。

精确与主目录265／3677、完整ESLint通过；独立正式build／4011静态／4037guard通过，桌面9＋真实CDP触屏9组通过，页面／console／业务写／站外0。实图已展示，原生120秒未答复，不视为验收。预览http://127.0.0.1:65082/editor，空匿名本机API，不接OAuth／生产写。未提交或发布，公众日志仍212，主目录引用／索引及其它工作／旧预览／草稿保持。详见TEST_REPORT §2.80与timeline-object-time/VERIFICATION.md。

## 编辑器四项在途功能（2026-10-17，已授权上线）

用户在四项清单后明确「全部发布」。物件重叠自动吸附、Ctrl＋逗号／句号90°旋转、胶囊避让并删除顶部灰层、拖动物件时胶囊跟随均已上线；下方对应「未发布／待验收」段落仅保留历史。本轮聊天授权独立记录，不改写原生验收超时。

独立pi/editor-pending-release基于Private abeea28；发布源c1078c340ac1e0bfea214b8c99459fbe9eda2789已同对象备份Private。Worker4ab51e06-7d22-4475-ab7a-e7db6a598b1b于北京时间2026-10-17 01:45:50接管100%。精确264／3657、完整ESLint／前后端类型、202workerd、正式build／4011静态／4037guard／dry-run及本机Edge27组通过。生产88项HTTP／24资源哈希、编辑器20组及工坊8组通过；5条既有统计CSP及5关联失败单列，其它页面／console／非统计资源失败／业务写0。旧209日志逐项保持，新增3条至212，01:39:41标文案记录时刻。端口占用、旧日志断言与导出证据空白检查失败均保留，未称全首跑。

未改cloud／public／scripts／工坊实现与配置，保留8857导出和四类采样、schema3／GC／地图pin／维护恢复身份保护。主目录旧引用／索引、其它在途工作、旧预览与草稿保持。详见TEST_REPORT §2.79和`ui-audit/2026-10-17/editor-pending-release/RELEASE.md`。

## 8857导出与CC0采样合并发布（2026-10-16，已确认上线）

用户最新明确要求发布8857按钮与这次采样包，以聊天选择／授权为准，不改写旧unanswered。独立pi/workshop-export-samples-release基于0f7f809，仅合并8857完整按钮／范围进度取消／混音复用及四类1990原WAV，排除日本乐器、草稿分层和其它在途编辑器功能。

精确264／3624、完整检查、202workerd、build／4011静态／4037guard／dry-run及Edge17组首跑通过；实现源7beaf8b已同对象备份Private。Worker fdb31108-a1b0-4cb1-9b72-569860f362cd于2026-10-16T15:35:04.418Z（北京时间23:35:04）接管100%。生产88项HTTP／24哈希、Edge8组及209日志ID／顺序首跑通过；2条统计CSP与2关联事件单列，其它异常／console／业务写0。上传SDK自动重试及原件／日志空白检查失败保留。

旧主目录引用／索引、其它在途代码、旧预览与草稿保留；只定向同步公众日志和交接，不从混合目录再发布。未来回退须保留新增来源ID／rootNote、schema3／工坊GC／地图pin／维护恢复身份保护。详见TEST_REPORT §2.78和workshop-export-samples-release/RELEASE.md；域名／OAuth／*/15 cron／旧域与版本预览禁用不变。

## 工坊四类CC0乐器采样（2026-10-16，本机已验收，后随§2.78发布）

用户采纳建议并排除日本乐器。钢琴66、古典吉他48、电吉他1584、小提琴292，共1990原WAV／901595982字节；逐原件SHA核对，作者／逐包CC0许可保留。电吉他另192个未取得定音映射的条目不纳入，原1957鼓组不变。新乐器入口、奏法／音名搜索与虚拟列表按需读取，SFZ仅提取中心键；真实原音音高随重置、草稿／完整工程保留，三种导出与云保存声明接原许可路径。

pi/instrument-samples基于0f7f809，精确261／3605、完整ESLint／类型、202workerd、正式build／4011静态／4037guard及Edge10组通过，实际仅4次选中原音GET。截图已展示，新8859已打开，原生2026-10-16T15:02:45.5042382Z返回6／Yes，仅验收本机。主目录定向同步后264／3657及完整检查通过，保留未发布导出改动、旧HEAD／索引／预览和草稿。未提交／发布，日志207；见TEST_REPORT §2.77与instrument-samples/VERIFICATION.md。未来发布同带静态资源与共享来源解析，回退继续保留新包ID／rootNote及既有schema3／GC／身份保护。

## 工坊导出流程前三项优化（2026-10-16，本机完成，待验收，未发布）

范围／条数直显、按钮旁进度／原因／取消、最近一份混音缓存24 MiB已实现；相同快照的预检／试听／导出复用，声音改变失效，导出名称／来源元数据仍重建。第4项草稿分层未做，本机DB结构不变。原大小、完整尾音、相对音量、衰减及身份／取消保护保持。

pi/workshop-export-flow精确263／3615、完整ESLint／build／2037guard和Edge7组通过，含16条320px边界与实际WAV／ZIP、取消重试。新8857预览已打开，实际图已展示；原生调用未取得答复，unanswered，不套用旧按钮Yes。未提交／发布，旧预览及引用／索引保持。详见TEST_REPORT §2.76与workshop-export-flow/VERIFICATION.md。

## 工坊导出按钮重设计（2026-10-16，本机已验收，未发布）

导出改为38px一体式深色玫瑰描边、粉色图标及细分隔，格式菜单标识当前单选，原单条／ZIP／混音及禁用、预检、下载语义保持。仅Page／CSS、新展示组件与6项测试；独立pi/workshop-export-design基于0f7f809，不混入主目录其它在途内容。

261／3602、完整ESLint／build／2037guard与真实Edge5组通过。实图展示后原生6／Yes于2026-10-16T13:32:23.4181352Z验收，本机新预览8855，尚未发布或提交，不沿用前轮发布授权。详情见TEST_REPORT §2.75及workshop-export-button/VERIFICATION.md；旧预览、草稿及引用／索引保持，现役仍为4a296809。

## 工坊波形与加载缓存修复（2026-10-16，已确认上线）

用户明确修复后发布，并在新8853预览确认。切卡复用常驻波形／小峰值摘要，不再清空或重算；声音参数变化才更新。前轮原音共享和30秒库列表缓存一并上线。首次原生No保留，后续确认是聊天答复，不冒称原生Yes。

独立pi/workshop-cache-release源c821041已同对象备份Private；Worker4a296809-c92d-4141-8a55-46ad466dab7f于北京时间20:57:29接管100%。精确260／3596、完整ESLint／类型／build／2037guard／dry-run和生产73只读HTTP／24哈希／Edge7组通过。真实采样切卡20次的重算、加载、清画布与重挂均0，音量改变更新1次；公众日志207条逐项一致。统计CSP4条与关联4事件单列，其它异常／console／业务写0。两份来源许可文本仅换行变化，WAV、后端／配置／依赖保持。详见TEST_REPORT §2.74及本轮RELEASE.md。旧引用／索引、在途功能及旧预览保留；后续发布以最新Private为基线，不使用旧混合HEAD覆盖。

## 工坊／音效库加载缓存统一（2026-10-16，历史本机验证，本轮随§2.74上线）

用户明确按只读审查建议实施。原音共享缓存／在途去重、独立取消和20 MiB流预算；普通库原音只存当前身份内存最多一小时，静态采样可持久一天，两层分别200项／64 MiB。库列表内存缓存30秒，显式force、身份变化及库写前／写后失效，旧响应不得回填；目录刷新和工坊直接云保存配套接通。未改视觉、后端、配置、依赖、采样或公众日志。

主目录259／3624、完整ESLint、正式build／2011静态／2037guard通过；真实Edge7组首跑通过，关闭HTTP缓存后5次试听仅1次GET，跨页面、手动刷新及鼓组跨整页刷新复用通过，无生产访问。首轮测试环境／隔离及并行复制超时记录见TEST_REPORT §2.73和`ui-audit/2026-10-16/workshop-loading-cache/VERIFICATION.md`。未提交／发布；原引用、索引、其它在途文件、旧预览服务及独立发布树保持，本机混合包不得直接发布。

## 工坊琴键／调音分框与内部滚动（2026-10-16，已验收上线）

用户最新明确WORKSHOP-14：琴键和音效调整分为两个独立框，滚动条放在音效调整内部，整体高度不能超过当前视口。覆盖前轮整aside统一滚动。透明aside不滚，琴键独立固定，调音标题固定，仅.workshop-inspector-scroll内部纵滚；短屏44px键高仍保留25键、八度、MIDI与名称，手机维持横键与有界参数区。track.id重挂及既有参数／音频／云工程／导出逻辑保留。

实际截图独立原生验收于2026-10-16T11:09:41.3036605Z返回6／Yes，绑定本机415883构建；用户随后最新明确「发布」，本次授权另记authorization.json，不改写原生记录。本机104项与真实Edge六组及条形追加检查通过；最终发布包只再增加1条公众日志至205，旧204条逐项保持，19:09:41标为验收记录时间。最终精确包258文件／3566项、完整src/tests ESLint、正式build／2011静态／2037guard及dry-run全过，index SHA256为7f7ae0ebaededbf7ea683c07fd8f15c56847f70b3f375596ead0182b20441f44。

实现／发布源b89a8c1c059cf1abd4dfb9bcb7be927eb3291029已按同Git对象备份Private master；Worker e7a5b46b-6eb7-482c-824a-00d6f43b1a25通过deployment b9b71a2b-41fb-4a46-840e-bf2c56ec6f99于2026-10-16T11:17:21.799051Z（北京时间19:17:21）接管100%流量。73项只读HTTP最终通过、24份JS/CSS哈希匹配。首轮5个SPA直链200但入口不匹配，原失败证据保留；仅复查这5项，同URL不加查询串／不绕缓存均与最终index字节SHA完全一致，未冒称HTTP全首跑。生产匿名Edge6组首跑通过，500px首屏／页尾两框有界、参数正文99px；独立内滚不带走琴键／标题，切卡与撤销、390／320手机及205日志顺序全过。3条既有统计CSP及3个关联资源事件单列，页面异常／普通console／非统计资源失败／业务写／阻断外网均0。生产核验无OAuth完成、导入上传、云保存或重绑；普通GET／HEAD可更新限流／懒建状态。

以TEST_REPORT §2.72与ui-audit/2026-10-16/workshop-split-panels/RELEASE.md为准。后端／配置／依赖、1957原采样与许可、域名／OAuth、*/15 cron、旧域与版本预览禁用保持。回退须保留schema3、工坊引用GC及维护恢复身份保护。主目录仅定向同步本轮源码／日志和文档，旧86e16a3引用／索引、其它在途工作、旧8849与8851服务和用户草稿保留；发布使用独立codex/workshop-release精确树。

## 素材库风格统一与右侧调音（2026-10-16，已验收上线）

用户以新旧素材列表截图明确要求统一最新风格，并将调整功能放在右侧琴键下方悬浮跟随；覆盖此前卡片内参数展开的位置要求。以真实鼓组紫灰／粉色条目为基准，共享SoundLibraryPanel统一背景、目录、搜索、状态、58px双行条目与轮廓播放／编辑图标；目录和搜索虚拟列表高度同步。编辑器原拖入、缺失引用重绑与绑定数量保持，工坊仍创建独立副本，不自动修改源库。

右侧aside.workshop-sidebar为唯一sticky／纵向滚动区域，琴键在上，当前音量／声像／偏移、包络、效果器、声源及配方在下。中间纵卡仅保留波形、试听与只读摘要，点选后右栏唯一参数区按track id更新；按id重挂参数区，中断旧触摸滑块手势以防切轨后串改。窄栏效果器单列；700px以下恢复正常流、横琴键和下方参数，短屏可独立滚右栏到末端。不改音频处理、云数据、后端、依赖或其它未发布编辑器功能。

精确树基于最新Private发布源ff46ae2，位于C:/Users/<user>/.codex/worktrees/workshop-release/osu-sound-library；6份源码／现有测试在核对主目录仍等于旧版本后定向同步，原HEAD／索引与其它在途工作保留。15文件／137项、完整src/tests ESLint与正式build／2011静态／2037guard通过，最终index SHA256为f01ab93bdcb30cbbda03c26966e2db782c2ce2fb02b9c471a6ca981e1aff88af。实际Edge同一最终包11组核验通过；实际工坊与编辑器图展示后，独立原生弹窗于2026-10-16T10:20:02.4787768Z返回6／Yes。用户随后明确「发布」，授权本轮上线；以ui-audit/2026-10-16/workshop-library-layout/VERIFICATION.md和acceptance.json为准，不沿用上轮Yes。

本机预览http://127.0.0.1:8851/workshop，只读匿名公开库GET／HEAD代理，不转发凭据、写接口405、OAuth拒绝；未改旧8849服务或用户草稿。实现／发布源`8893873d7a106ab981e479374d63d9bce278f28f`已按相同Git对象备份Private master；Worker `4bfdcc15-ac43-4825-900e-37e974761573`通过deployment `08b1f5b0-c2c7-4fbf-a205-f4333ba2fb72`于`2026-10-16T10:26:49.140647Z`（北京时间18:26:49）接管100%流量。正式258文件／3566项、完整src/tests ESLint、2011静态／2037文件guard及dry-run通过。

生产73／73项GET／HEAD和24份JS／CSS哈希一致；匿名Edge增量6组及204条公众日志ID／顺序逐项核对首跑通过。应用异常、普通console、业务API写和非统计资源失败均0，4条既有统计CSP及4关联失败单列。仅匿名读取与临时本机参数，不在生产登录、OAuth完成、导入上传、云保存、拖入或重绑；普通读取仍可能触发限流／懒建，不称数据库零变化。最终index SHA256为`0ddc3e1671988041104f79566f25b3a7cfb70b6a38b0c0e1e1c01e03aa49b3cf`，与已验收f01ab9包仅两条日志变化，音频／UI逻辑相同。

原目录仅定向同步本轮6份源码／现有测试和3份公众日志，旧HEAD／索引与其它在途编辑器功能保留。未从混合目录发布。完整证据位于`ui-audit/2026-10-16/workshop-library-layout/RELEASE.md`、PRODUCTION_VERIFICATION.md与production-http.json；当前精确源码在已附加workshop-release工作树。

## 完整音效工坊发布（2026-10-16，已验收上线）

用户在最新右侧琴键实际截图原生验收Yes后明确「发布」，授权覆盖完整工坊与必要入口、真实鼓组、成品云音效库、完整私人云工程、多条组合与右侧琴键。独立codex/workshop-release基于Private master 5873e6b整理，排除主目录未发布胶囊、快捷键和物件吸附，保留正式编辑器及其旧保护。主目录旧HEAD／索引不重置。

工坊最多16条完整波形纵卡，参数在当前卡内展开，独立history／音量／声像／起始偏移／琴键音高，支持单条成品／旁路及所选组合成品／旁路。三层手动合成、导入／裁剪、六效果器、电脑／屏幕／可选Web MIDI和配方保留，预设只留真实鼓组与站内库。右侧两行25键与左库同顶距sticky，窄桌面素材库折叠、手机横键。单条WAV、独立WAV ZIP与按帧偏移混成WAV三种导出，完整尾音及作者许可保留；真实峰值／统一衰减可预检。

登录可把当前成品WAV保存到自己的同来源库或新私人库，完整工程可另存私有不可变快照／打开／删除，并支持自含原素材工程ZIP往返。原音SHA、16条／20MiB单份／128MiB总量校验，全量解码后原子替换；共用编辑器云额度、预留、账号锁与GC保护。schema editor v2→v3按认证请求懒升级，只新增两表两索引，无手工远端迁移。**已有工坊云工程后不得直接回滚不认识其引用的旧Worker；回退包必须保留schema3和两处GC保护。** 管理员维护ZIP仍不备份私人工程，完整备份用用户工程ZIP。

正式素材1957个原WAV、534117308字节，加catalog／来源／CC-BY-SA／CC0四文件；逐字节与SHA匹配，按需读取，不首屏下载。精确包258文件／3565项、完整ESLint、前后端类型、build／2011静态／2037guard、正式dry-run通过；真实workerd202＋11＋9、v2升级11断言通过，无出站。公众日志新增6条至202，旧196不变，时刻标为真实验收或文案记录，不冒充部署时刻。详细本机及上线状态以ui-audit/2026-10-16/workshop-release/RELEASE.md为准。


发布前发现并修复维护恢复的账号身份边界：users不再DELETE或分批重建；缺失现有账号／身份置换在写前及D1事务内拒绝，全部用户一次原子UPSERT。实际规范列名由PRAGMA校验，拒绝大小写／rowid别名与重复元数据表；用户JSON总量超过1MiB写前413。19项维护单测、真实workerd10组／53断言与最终202项基础回归通过，正常600账号恢复及私人项目／原音保留已核验。修复使用独立前置调查与一次候选审查；审查发现列名别名绕过后已封堵并验证。安全专项证据由Codex Security托管，report_validation.md位于独立树对应target collection；源码回归为tests/cloud/maintenanceRestoreIdentity.test.ts。回退必须同时保留这项身份保护和工坊引用GC保护。

实现／发布源`30470e792708c8f7257f06482dd38ffce1f8a292`已按相同Git对象备份Private master；Worker `1e5431cc-0383-4d20-9a26-25a44bf5232a`通过deployment `79042b0b-941d-44d3-87f7-82c707098ef3`于`2026-10-16T09:45:48.817715Z`（北京时间17:45:48）接管100%流量。依赖、Wrangler配置、域名／OAuth、*/15 cron、旧域与版本预览禁用保持。

生产73／73项GET／HEAD及24份JS／CSS资源SHA256核对通过，真实匿名Edge十组和全部202条日志ID／顺序核对通过。应用异常、普通console、业务API写请求与非统计资源失败均0；7条既有统计脚本CSP及7条关联失败单列。没有生产登录、OAuth完成、上传、云保存、删除或手工迁移；普通读取仍可能更新限流／懒建状态，不称数据库零变化。详见本轮PRODUCTION_BROWSER_VERIFICATION.md、production-http.json及production02/browser-result.json。

Git直连GitHub失败后，经已有7892代理按同对象成功备份；production01在第三套音频尚未读取完成时过早断言卡片数，截图和失败记录保留。仅补全真实完成等待后production02十组全过，未因此修改产品。主目录旧HEAD／索引及其他未发布工作保持，不从混合目录覆盖现役；回退继续保留schema3、工坊引用GC与维护恢复身份保护。
## 工坊右侧琴键（2026-10-16，本机已验收，未发布）

琴键位于右侧并与左素材同sticky顶距，25键分两行，当前音效随点选更新。701–1100px保留右侧琴键、素材库折叠到上方；700px以下横琴键，短屏可滚侧栏。104项工坊测试、受影响ESLint／正式build与Edge5组通过；实际截图原生弹窗于2026-10-16T08:44:18.0544312Z返回6／Yes独立验收。本机8849已刷新，未提交／发布，Figma未同步。本轮证据见TEST_REPORT §2.69及workshop-keyboard-sidebar/VERIFICATION.md。

## 工坊编排、声像与整组工程（2026-10-16，本机已验收，未发布）

用户明确采纳六项建议：卡片内参数随选择展开且锚定不跳，0–10秒组合偏移、左右声像、复制独立条、完整私人云工程及真实峰值提示。单条／ZIP不含偏移静音，混音按帧放置／保留尾音；峰值检查不打断试听。工程可完整本地ZIP导入导出、登录后另存私人不可变快照／列表打开／删除，保持全部源素材和参数；共用现有editor存储额度／锁／预留／GC，不改原单条云WAV。严格SHA与容量校验、全部解码后原子替换，身份／取消／失败保护当前制作，副本共享素材恢复只解码一次。257／3585及前后端专项通过；实际截图原生弹窗于2026-10-16T08:28:05.3183003Z返回6／Yes确认本机交付，不含发布授权。最新以TEST_REPORT §2.68和workshop-arrangement/VERIFICATION.md为准；未提交／发布，Figma云端仍受额度限制未同步。

## 工坊多音效组合（2026-10-16，本机已验收，未发布）

最新纵排再过254／3562、ESLint／正式build／2037guard，实际Edge13组通过。桌面实图展示后，原生弹窗于2026-10-16T07:56:31.8997871Z返回6／Yes验收最新本机纵排及组合旁路，明确Figma未同步且不授权发布。当前以TEST_REPORT §2.67和VERTICAL_VERIFICATION.md为准。

最新用户更正覆盖横向小卡：完整大波形卡纵排，点选任一卡后下方共用参数独立调整；每卡成品／旁路和独立音量，组合成品／组合旁路分开。近视口串行生成小峰值摘要，不留16份成品PCM；最新独立验证／验收见workshop-multi-audio/VERTICAL_VERIFICATION.md。Figma仍旧横排，最新纵排因Starter调用额度未同步，归档脚本可审阅，不沿用前版Yes或冒称当前设计云端一致。

254／3562、完整ESLint／build／2037guard、最终实际Edge11组通过；15份WAV／ZIP核对，实际增益及混音最多1LSB误差。最终截图原生弹窗于2026-10-16T07:41:54.9304544Z返回6／Yes验收，不授权发布，完整证据见本轮VERIFICATION.md及acceptance.json。

最新需求为自由添加多组音效、每组独立调整及音量、单条／独立WAV打包／混成一个WAV导出。已实现16组上限、逐组参数history／音高／0–200%音量、所选参与组合，原始／解码分别128MiB；同时混音并保留最长尾音，峰值过载统一衰减不自动增益。真实鼓组／站内素材／多文件新增，首批未改空占位替换，显式换文件只更换当前条。整组原子缓存兼容旧单条，云保存只当前成品；三种输出保留来源许可与修改记录，ZIP同名去重及SOURCES.txt。Figma和帮助同步，停止按钮不回归。详见TEST_REPORT §2.66及workshop-multi-audio/VERIFICATION.md，验收独立记录，不复用旧Yes。未提交／发布，不重置混合树其他在途工作或旧引用／索引。

## 工坊重新排版与云保存（2026-10-16，本机已验收，未发布）

最新用户明确不需要试听区停止按钮，已删除该方形按钮与手机窄按钮特例，仅留试听成品／旁路效果；Figma同步。250／3534、ESLint／build再过，当前本机页实际刷新已核验；未发布，见workshop-redesign/REMOVE_STOP.md。

后续用户反馈滑块不好看，已改为3px细轨／10px滑钮、零点双向填色及悬停／焦点反馈，Figma16控件同步。原生参数／触摸／方向键与单步撤销保持；250／3534、ESLint／build再过，Edge专项6组通过。此新样式独立验收见`ui-audit/2026-10-16/workshop-redesign/slider-polish/acceptance.json`，不沿用上一排版Yes，未发布。

新样式实图已展示；原生弹窗180秒未答复，06:55:05Z记录unanswered，滑块样式尚待验收。

用户最新明确：预设只留真实鼓组和站内音效库，删除其它预设及多余介绍，Figma重设计；成品可登录后保存到自己云库，也可直接导出。Figma三张可编辑稿位于`https://www.figma.com/design/eW8cNgh7mQKac5g2sIt1PH?node-id=3-150`（用户所选初音MI_lai's team）。实际页面已按左素材／右调音与波形／底部琴键重排，手机折叠素材；配方区折叠，来源许可仍完整可达。删除五普通合成预设及三套stable／整包下载，保留手动合成和旧配方兼容。

云保存上传固定快照的处理后WAV到本人同来源库，或新建私人库；服务端完整不可变版本追加、同名拒覆盖，复用配额／审核／CAS，不下载整库到浏览器。外站作者真实derived声明沿用转载审核，不伪造osu ID；现有库可见性保持。账号切换、旧渲染迟到及成功响应损坏的重复保存保护配套。覆盖此前“不接云保存／旧合成折叠保留”历史边界。

最终250文件／3534项、ESLint、build／2037文件guard、cloud类型、原202＋新增11组真实workerd、Edge16组及最后CSS定向2组通过。实际截图原生弹窗于2026-10-16T06:45:38.640Z返回6／Yes验收。证据见TEST_REPORT §2.65、`ui-audit/2026-10-16/workshop-redesign/VERIFICATION.md`及acceptance.json。本机8849保持匿名公开只读代理，预览不接真实登录或云写；登录和云保存由隔离API及真实workerd验证。未提交或发布，混合树其它工作与旧HEAD／索引不重置，后续发布安全对齐Private master并维护公众日志。

## 真实鼓组、音效库编辑与来源（2026-10-16，历史实现，后续更正以上节为准）

用户后续不满意合成听感，改要求真实采样导入、音效库直接编辑与页脚来源。三套1957个原始WAV（约509.4MiB）已完整登记；工坊默认真实鼓组浏览、旧合成折叠。复用站内目录／搜索／试听／刷新与副本编辑，首页／收藏增加交接；不覆盖服务器素材。原音导入清除旧预设，取消／账号变化隔离，库与鼓组30秒、自选文件15秒、20MiB上限；缓存恢复一致。页脚作者／来源／许可及本地全文、处理后WAV的来源／许可／修改标签配套，AVL CC-BY-SA／Gogodze原素材CC0不混淆。

248文件／3513项、完整ESLint、build／2036文件guard通过；正式public2011（旧50保留＋1957 WAV＋4目录／许可），仍逐文件白名单，无ZIP／测试素材混入。新Edge10组＋旧工坊14组通过；实际匿名公开库含官方45／Lasse2442，真实all purpose clap读取进入本机编辑通过，无生产写接口或OAuth完成。私有库／登出为隔离接口，普通GET不称数据库零变化。

本机8849已更新匿名公开库只读代理，不带Cookie／Authorization，写接口与OAuth不代理，刷新可实际试公开库；旧段“空API桩”仅此前状态。实际截图展示后原生验收120秒超时，未取得本轮答复，详见TEST_REPORT §2.64及`ui-audit/2026-10-16/drum-library/VERIFICATION.md`／acceptance.json。未提交、推送或部署，不重置混合目录其他在途文件／索引／引用；未来发布另需授权，安全合并Private master并纳入采样许可及全部正式音频。

## stable原创预设（2026-10-16，本机已验收，未发布）

新增玻璃脉冲／木质鼓机／像素电路三套，各覆盖本站stable清单45项，共135份原创合成，无第三方采样或新增依赖。工坊八分类、可取消整套下载（45 WAV＋45 JSON）、标准命名单项导出、循环和多触发配方及风格／用途恢复配套；语音用途为电子提示，循环按住琴键发声、松手停止，原短音规则保留。不穷举stable所有声音，不自动覆盖皮肤或上云。

247文件／3503项、完整ESLint、正式build／74文件guard、新预设真实Edge6组及旧工坊14组通过；135份实际WAV逐项核对。用户获得实际截图与试听后，原生弹窗于2026-10-16T04:02:00Z返回6／Yes验收；未授权发布，不称逐文件耳听。ZIP／短试听见`ui-audit/2026-10-16/stable-presets/packs/`，证据见TEST_REPORT §2.63和`ui-audit/2026-10-16/stable-presets/VERIFICATION.md`。本机8849刷新可用；未提交或发布，不重置混合工作区其他在途内容／索引／引用。

## 音效工坊与琴键（2026-10-16，本机已验收，未发布）

用户明确按前轮建议实施。独立`/workshop`／`src/workshop/`提供三层合成、音效导入／裁剪、音高与包络、六种可排序效果器、屏幕／电脑琴键、可选Web MIDI、配方与WAV。浏览器本机计算，保持时长移调复用已有MIT Signalsmith并保留完整许可；不新增依赖、采样包、云上传或改谱面播放链。本机草稿独立DB，失败保留与重试、离页落盘，路由／帮助／登录返回配套。

246文件／3494项、完整src／tests ESLint、正式build／74文件guard、cloud类型及202项workerd通过；真实Edge正式CSP下14组通过，含双指、真实PCM/WAV、逐个效果器与IDB故障。实体MIDI为隔离模拟，未测硬件。8条Edge内置下载页诊断单列，应用异常／console／业务写／外网0。实际截图及失败轮次见TEST_REPORT §2.62和`ui-audit/2026-10-16/sound-workshop/VERIFICATION.md`，用户查看最终实际截图后，原生弹窗于2026-10-16T03:39:50Z返回6／Yes验收，结果见acceptance.json。本机`:8849/workshop`为只读空API隔离预览，不接OAuth／生产；未提交或发布，旧索引／引用和其他在途工作保留，未来安全合并发布时另维护公众日志。

## 物件轨外缘接触即框选（历史，2026-10-15，已验收上线）

用户明确更正：碰到物件外形就选，不等中心。已用14 CSSpx实际绘制外缘相交替换下节中点规则，缩放／DPR一致，不含蓝环或点击容差，视口边缘显示同步；播放锚点、持续延长、Ctrl和右键松手保持。16+2项回归先红后绿，精确包243／3437、ESLint／build／69文件guard／dry-run通过，实际截图原生Yes。源34aa1a0（历史，2026-10-15）已备份Private，Worker3631e4a7（历史，2026-10-15）于北京时间20:25:10上线100%；53项只读HTTP／17资源哈希、匿名Edge六组及日志196条检查首跑通过，统计CSP共5条单列，无页面／其它console／业务写。原目录同步3470项及构建通过，仍有其它未发布工作，不重置旧HEAD／索引、不从混合目录发布。详情见TEST_REPORT §2.61及本轮RELEASE.md第二轮。

## 时间轴物件轨ppy框选（2026-10-15，前一中点版，现已被更正）

用户最新明确按ppy做。固定源码确认时间锚定、每帧更新与时间中点闭区间判据；向用户说明不是图形外沿相交。复用原§2.53未发布内核，保留按下时间锚点、Ctrl和右键松手提交，不重写无关功能。新增圆圈／滑条／转盘3项精确入选帧回归及1项帮助回归；混合本机包243文件／3460项、ESLint／build／69文件guard通过，实际Edge三组首跑全过，静止指针、未松手时面板已有2个选中。原生弹窗Yes后用户明确「发布」。独立93f7419基线发布源dca7eee已备份Private，精确包243／3428、ESLint／build／69文件guard和dry-run通过；Worker a88f1e80于北京时间19:37:19接管100%。53项生产只读HTTP、17资源哈希、实际匿名Edge播放三组与日志页195条逐项检查首跑全过；时间轴和日志页各1条既有统计CSP单列，无页面／其它console／业务API写。合成文件仅本机副本，不做上传、云保存或OAuth完成。原目录同步后243／3461及ESLint／build通过，仍含其它未发布工作，旧引用／索引不重置。详细发布见TEST_REPORT §2.60和`ui-audit/2026-10-15/timeline-box-ppy/RELEASE.md`；§2.59保留此前本机验收。

## 公众更新日志（2026-10-15，已验收上线）

用户要求面向大众的完整更新日志，按日期和具体时刻写所有有记录的功能变化，先做本地Figma美术模板。本机Figma 126.10.10已实际新增「更新日志设计」页，桌面／手机／查找及早期记录三张画板；原Page 1保留，未移动文件或更改权限。完整原生.fig位于 `ui-audit/2026-10-15/changelog-design/changelog-template.fig`，并有PNG／SVG预览与导入包。用户原生弹窗先确认美术「符合要求」；后续已按用户要求完成实际页面并发布。

已补齐194条公众功能记录，344条来源全部归类（232条覆盖、112条支持维护不充数），包含原始README支持的6条初期功能；未知日期／时刻不补写，确切上线时刻与留存时刻分开，北京时间跨日正确。`/changelog`及顶栏／编辑器帮助入口、日期／月份／类型／全文与继续加载、手机、登录返回和未保存保护均完成。数据为前端静态公众文案，不读后台操作日志；后续功能发布同步维护。

精确隔离包243文件／3403项、202项workerd、ESLint／构建／类型／69文件guard和本机Edge十组通过，最终实际截图原生弹窗Yes。实现／发布源a896713已备份Private，Worker205699d9于北京时间18:12:56上线100%；53项生产只读HTTP、17资源哈希和匿名Edge六组首跑全过，5条既有统计CSP单列，无页面／其它console／业务API写。详见TEST_REPORT §2.58及`ui-audit/2026-10-15/changelog-release/RELEASE.md`。

发布使用基于ff682f2的独立`codex/changelog-release`工作树。本目录已定向同步本轮源码，原86e16a3引用／索引和其它未发布工作保留；混合包243文件／3456项、ESLint／build通过，不替代精确包验证，不从主目录直接发布。设计目录保留的是前一阶段证据，不应再以其中「页面未实现」的旧状态判断当前网站。

## 项目可靠性与资源优化（2026-10-15，已验收上线）

按用户「按照建议去优化」落实保存／缓存／恢复、历史分页、大包版本上传、失效音频缓存、D1查询与前端静态检查。保存使用固定快照和编辑revision；恢复用单个IndexedDB事务，DB仍v5；文件／版本分别分页，旧文件书签不依赖第一页；两种上传共用分片流程。隐私最终复核、配额、音频播放和原在途功能保留。主目录3443项通过；隔离发布包242文件／3390项、前端及测试ESLint、构建／类型、67文件guard、201项真实workerd和本机Edge五组通过。原生截图验收Yes后，用户明确要求发布；实现／发布HEAD `43d15ef` 已备份Private origin/master，Worker `ee81bb84` 于北京时间2026-10-15 14:16:32接管100%，旧域关闭、cron与pin保护保持。47项生产GET／HEAD／15资源哈希和匿名Edge五组通过；5条既有统计CSP单列，无页面／其它console／业务API写。生产未执行OAuth、测试上传、云保存或迁移；匿名导入仅本机副本。详情与网络／脚本失败见TEST_REPORT §2.57及本轮RELEASE.md。

发布工作树位于 `C:/Users/<user>/.codex/worktrees/project-reliability-release/osu-sound-library`，分支 `codex/project-reliability-release`。原目录仍保留86e16a3及全部工作文件，不将其它未发布胶囊／时间轴／快捷键／吸附混入；后续先安全合并最新origin/master，不能从旧HEAD直接覆盖现役。

## 物件重叠自动吸附（2026-10-15，已验收，未发布）

按用户要求参考ppy的nearby-object规则，6.4谱面单位内吸附可见圆心／滑条路径端点／可见折点，排除已选中目标、堆叠返回原坐标，多选任一点可使整组对齐。拖动、锚点、放置ghost与实际提交共用；不改时间、音效、原拍长、同刻替换、历史或专注门控。原有胶囊／快捷键／时间轴在途工作保留。

238文件／3413项、编辑器ESLint、build／67文件guard及真实Edge八组通过，最终导出与基线一致，页面／console／业务写／外网0。用户查看三张实际截图后原生弹窗返回Yes确认「符合要求」；未提交／未发布，8847可试用。详见TEST_REPORT §2.56及 `ui-audit/2026-10-15/object-overlap-snap/VERIFICATION.md`。下项胶囊单独验收未取得答复的记录仍保留，不扩大本次授权。

## 胶囊拖动物件跟随（2026-10-15，待验收，未发布）

用户明确补充拖动物件时实时跟随并上下换边，仅旋转／缩放控件操作时固定。移除所有几何预览统一冻结的store，保留局部范围更新和控件interaction锁；不改画布、模型与历史。真实Edge先红复现，修复后五组首跑通过；3394项、编辑器ESLint与正式build／67文件guard通过，撤销导出与基线一致。实际截图已展示，原生验收调用超时未取得答复，未提交／未发布。详见TEST_REPORT §2.55与 `ui-audit/2026-10-15/capsule-follow-drag/VERIFICATION.md`。覆盖下方「拖动冻结」在物件拖动上的旧语义；此前Ctrl+<／>快捷键已验收未发布（§2.54）。

## 时间轴框选按下即锚定谱面时间（2026-10-15，已验收，未发布）

用户要求参考 ppy：起点固定按下时的谱面时间，播放时随轨道内容移动并延展，另一端跟随指针。`TimelineCanvas` 左右键框共用时间范围，保留既有中点查询、实时选择、Ctrl/Cmd 加选和右键松手提交；补齐反向跨越、缩放／改宽、起点离屏、松手终算及跳帧签名，帮助同步。按用户要求在 pointerdown 记录，比 ppy 首次 HandleDrag 初始化更早。

8项回归先红后绿；237文件／3384项、完整编辑器ESLint、正式build／67文件guard与真实连续播放Edge三组通过，实际音效导出与单步撤销核验通过，页面／console／业务写／外网请求均0。用户看过三张实际截图后通过原生弹窗回复「符合要求」，未授权发布，未提交／未上线；原胶囊及其他工作文件保留。刷新 `http://127.0.0.1:8847/editor` 可本机试用。详见TEST_REPORT §2.53及 `ui-audit/2026-10-15/timeline-time-anchor/VERIFICATION.md`。

## 胶囊自动换边，不增加顶部灰层（2026-10-15，已验收，未发布）

用户更正：上方不要单独灰色层，悬浮胶囊被布局遮挡时换另一边。本轮删除顶部预留带，不改画布尺寸／位置，优先上方、再下方、必要时侧边；避让浮窗、展开底栏及控制点，保留拖动冻结、历史与音效专注。覆盖下节工具带设计，不覆盖其余选择与变换行为。

237文件／3377项、编辑器ESLint、正式build guard和真实Edge七组通过，最终导出与基线一致，异常／console／业务写0。自动底栏动画初次失败及修复保留；用户看过实际截图后通过原生弹窗确认「符合要求」，尚未授权或执行发布。详见TEST_REPORT §2.52与 `ui-audit/2026-10-15/transform-capsule-flip/VERIFICATION.md`。现有时间轴中点框选工作文件保留。

## 四角选区与旋转缩放工具条（本轮已验收上线）

用户已验收四角 ∟ 无连接边＋正上方水平工具条的设计及实际编辑器截图，并明确「应用到线上」。选区用实际路径外缘，局部 store 缓存同步预览，工具条上缘与框外锚点避让；原中心、历史、音效专注保持，重置空间几何一步撤销，Esc 先取消两画布实际手势。完整3360项／编辑器ESLint／正式build guard／dry-run及真实最终Edge13组通过，撤销与导出基线逐字节一致，无页面／console／业务写异常。发布细节见 `ui-audit/2026-10-14/selection-corners-release/` 和 TEST_REPORT §2.51；其它在途文件保持。主目录当前发布分支 `codex/selection-corners-release`，发布后新工作应以当前 HEAD／最新 origin/master 为基线。

发布HEAD `1706565` 已备份Private，Worker `f1fbcf77` 于 `2026-10-14T17:05:22.100Z` 接管100%；43项生产只读HTTP／15资源哈希与真实匿名Edge10组通过，现役 `EditorView-CvS-rDJS.js`，1条既有统计CSP单列，页面／非统计console／API写0。后端、配置、依赖、旧域禁用、cron和pin保护保持；本机夹具匿名导入没有上传或云保存，完整边界与首轮核验脚本失败见本轮RELEASE.md。

## 滑条实时预览与 New Combo（2026-10-13，已验收上线）

拉新滑条时，上方时间轴即时显示同一草稿的长度／终点，取消移除、完成转正式物件，不写模型或音频。转盘下方新增 New Combo：Q／按钮切换选中圆圈和滑条，或一次性应用下一物件；支持混合多选、撤销及自定义键冲突保护，音效专注仍禁止物件修改。用户明确要求部署并验收截图，HEAD `71cc811` 已备份Private；Worker `1d7b3125` 于23:43:01接管100%流量。3279项、ESLint／build／guard／dry-run、本机Edge6组、线上HTTP43项／15资源哈希及Edge16组通过；4条既有统计CSP单列，页面异常／业务写请求0。后端与配置未改，独立工作树基于 `24b8130`，主目录仍保留旧HEAD与工作文件。完整边界见TEST_REPORT §2.48及 `ui-audit/2026-10-13/slider-timeline-combo/RELEASE.md`。

## 编辑模式选项卡（2026-10-13，已验收上线）

上方新增音效专注／物件编辑，默认专注且阻止物件增删、几何编辑及对应撤销／重做；物件模式保留音效并开放三类放置、拖动与滑条锚点。用户明确补充同刻新物件自动替换旧物件（±2ms，一步撤销）。stable 多锚点／红点与右键最高优先已落实，锚点改动重新拍吸附长度；按住左键再右键的浏览器多键事件也收尾。新滑条头尾音效预设、草稿取消、时间轴模态保护、帮助和教程同步。用户验收后明确要求发布，HEAD `1a4ec00` 已备份Private，Worker `2c399395` 于23:11:16接管100%流量。3246项、正式build／guard／dry-run、本机Edge12组、线上HTTP43项／15资源哈希与Edge13组通过；4条既有统计脚本CSP拦截单列，无页面异常或业务写请求。详细证据与主目录旧HEAD交接见 `ui-audit/2026-10-13/object-edit-mode/RELEASE.md` 和TEST_REPORT §2.47。

## 个人主页官网作品（2026-10-13，已验收上线）

本人／公开个人主页推荐下方新增 Ranked 谱面与坟图，按官网上传者／准确状态列出，空栏隐藏。分页／错误重试／切用户取消／独立试听标识和官网作品收藏快照同步完成；只读官网列表带缓存与限流，不新增数据库表。229文件3172项、前后端构建／类型检查、主workerd200项、独立workerd14项与Edge16组验证通过。实际截图使用本机隔离数据，该阶段未查真实用户作品或操作生产；用户对实际截图明确回复「符合要求」，随后要求「发布」。详细边界见AGENTS对应节、TEST_REPORT §2.46及 `ui-audit/2026-10-13/profile-beatmaps/VERIFICATION.md`。

实现／发布HEAD `6cd3853` 已备份Private origin/master；Worker `1752a5f6-6ffb-4a7b-864d-0accd1cfd559` 于北京时间2026-10-13 22:51:34上线，部署 `913993fb-cce8-49e5-a770-ab043d13f5a9`，100%流量。独立发布工作树基于已上线书签版本aec86cf，排除主目录并行物件编辑改动。

精确发布包重新通过229文件／3172项、200项主workerd、14项独立workerd、16组本机Edge、正式build／67文件guard及dry-run。生产43项只读HTTP／15资源哈希与13组真实匿名Edge通过，公开账号3045895两类真实作品首屏各12张，卡片与响应匹配；无作品隐藏分支仍以本机测试为据。4条既有统计脚本CSP拦截单列，页面异常和业务API写请求均0；首轮证据脚本把收起抽屉当可见按钮的失败保留，修正选择器后通过。无生产OAuth、测试收藏增删、上传、云保存或手工迁移；普通读取可更新限流计数，不称数据库零变化。旧域禁用、15分钟cron及书签／地图发送pin保护保持。完整发布证据见 `ui-audit/2026-10-13/profile-beatmaps/RELEASE.md`。

**并行工作注意**：发布使用独立分支 `codex/profile-beatmaps-release`，工作树位于 `C:/Users/<user>/.codex/worktrees/profile-beatmaps-release/osu-sound-library`。主工作区master暂留aec86cf，个人主页代码仍在工作区，物件编辑改动继续保留；为避免干扰并行任务，没有重置主目录引用或索引。后续提交／发布须先对齐远端master并安全合并当前改动，不能从旧HEAD覆盖已上线功能。

## 云端书签与图主权限（2026-10-13，已验收上线）

实现／发布HEAD `cb53fd6` 已备份Private origin/master；Worker `2d733c61-67a0-47e9-b57d-348a34c36803` 于北京时间2026-10-13 22:32:09上线，部署 `8bc8aa3f-40fe-441a-ac8c-d57052379dd9`，100%流量。独立发布工作树排除并行个人主页作品与其它在途改动。发布包3097项全量、200项workerd、正式build／67文件guard、dry-run及21组本机Edge通过；线上42项HTTP／15资源哈希和8组真实匿名Edge通过。2条既有统计脚本CSP拦截单列，无页面异常／业务写请求；没有生产测试导入、云保存、评论、可见性切换或手工迁移。后续合法请求可懒建讨论表／补链接和身份缓存，不能称数据库无变化。旧域禁用、15分钟cron及pin保护保持。详见 `ui-audit/2026-10-13/bookmarks/RELEASE.md`。

新增云端书签／物件绑定／悬停最新评语／点击跳转高亮／评论胶囊与回复，并使用 osu! 标准 Bookmarks 导出。云文件默认公开、固定链接，文件历史记录旁可复制；只有服务器核验的官网谱面集上传者登录本站后可切公开／私人，保存他人图不获该权限。可识别的同官方谱面副本共用可见性；私有限制覆盖资源和讨论接口。打开链接创建独立本机副本，原图和未保存内容受既有替换守卫保护。

用户对初版截图纠正书签应在**底部整曲全览条**。蓝线／小旗与点击入口已迁至OverviewCanvas，上方详细时间轴不再展示书签；评论胶囊整体向上展开，讨论期间底栏保持可见，关闭后恢复自动收起。

底部迁移后全量3083项、最终全览72项和胶囊／帮助64项专项、正式构建与资源guard、编辑器ESLint、cloud typecheck、200项workerd及21组本机Edge验收通过。窄屏零宽全览的旧锚点问题已修复，真实触屏横竖屏通过。官网身份为隔离测试，不冒称生产OAuth／官网实测。实现与必要迁移／备份边界见AGENTS对应节、TEST_REPORT §2.45及 `ui-audit/2026-10-13/bookmarks/VERIFICATION.md`。用户已在原生验收弹窗回复「符合要求」，确认修正后的底部全览条书签与向上评论胶囊；本功能已按上述版本上线。

## 中央时间线重叠处加删线（2026-10-13，已验收上线）

实现 `1f53929` 已获用户实际截图验收，原生弹窗回复「符合要求」，随后明确要求「发布」。本项与循环音量 `c20025e` 从独立工作树固定HEAD `1d2eb1a` 发布，未包含主目录在途书签功能，已备份Private。Worker `9a176bc1-10e8-440d-9d52-ed488d9b71a8` 于北京时间21:13:32上线、100%流量，旧域关闭与15分钟cron保留。

光标停在中央时间线与细分线重叠处也显示「＋」，已有红／绿线时显示对应「－」。只移除快速悬浮的中央避让；中央拖动仍seek，拖中隐藏，原红绿线标签／短引线点击设置优先。帮助同步，本机证据见TEST_REPORT §2.43；发布复测2946项／ESLint／build／dry-run、生产39项HTTP／15资源哈希及7组匿名Edge通过，2条既有统计CSP单列，无生产业务写入或迁移。完整发布与换行边界见§2.44和 `ui-audit/2026-10-13/loop-timeline-release/RELEASE.md`。

## 转盘与滑条跨绿线音量（2026-10-13，已授权上线）

转盘循环原来整段取尾部音量、滑条身子整段取起点音量，现均按控制点实际时刻切换音量，slide／whistle同步。跨线保持同一音源，转盘变频及淡入淡出保留；显式转盘音量继续优先。跳转／变速／编辑重排／迟解码及转盘１秒试听同步，详见 AGENTS 对应节、TEST_REPORT §2.42 与 `ui-audit/2026-10-13/loop-volume/`。用户要求发布后与上项一起上线，发布事实与范围见§2.44。

## 右键音效优化与序号隔离（2026-10-13，已验收上线）

实现提交`e4a8e3b`，用户看过实际截图后回复「符合要求」，随后选择「现在发布到线上」。发布HEAD `3b1ad87`备份Private origin/master，Worker `291a6afb-791c-438f-b6e4-c20cbcc6533b`于北京时间18:17:45上线，100%流量。

开启右键功能时修改bank／三项附加音效试听新组合，首次右键覆盖、二次恢复，重叠框选按各项切换，undo／redo同步记录。音效序号≥2不借序号1，缺项默认，绿线切换当前组；面板删除回退显示、空位“—”。关联补齐滑条身子循环按控制点序号读取已添加文件，控件预览与正常播放一致。全量213文件／2909项、受影响及完整编辑器ESLint、build／67文件guard及真实本机Edge14组通过；正式dry-run、39项生产只读HTTP和15资源哈希通过。后端／配置未改，无生产业务写入或迁移，旧域禁用与cron保持；截图及完整发布边界见TEST_REPORT §2.41与 `ui-audit/2026-10-13/quick-hitsound/RELEASE.md`。

真实匿名生产Edge12组通过，实际验证控件试听与关闭、帮助和离页停止，截图已存；1条既有统计脚本CSP拦截单列，无其他页面异常。生产未导入测试素材或写业务API，重复右键／绿线与自定义音效场景以本机14组及线上资源哈希为据。

## 所有引导支持任意点击前进（2026-10-13，已验收上线）

所有３页引导共用整屏点击进入下一步，原导航按钮（含内部SVG）、跳过／关闭独立响应，末步点击完成；背景不被触发。短提示、既有演示与v4完成标记保留。用户截图验收并明确授权发布，实现／发布HEAD `92a7b0e`备份Private；Worker `897e6d9e-dc9a-4050-a49e-45d1fc7faab1`于北京时间17:09:24接管100%流量。2857项测试／build／ESLint、38组本机浏览器及39项线上HTTP／15资源哈希通过；实际匿名Edge完成线上编辑器9步与按钮／末步／刷新等15组检查，截图已存。3条既有统计脚本CSP拦截单列，页面无其他异常；本人页未登录实测，无生产业务API写入／迁移／上传／云保存。旧域关闭和cron保持，详见TEST_REPORT §2.40、本轮 `ui-audit/2026-10-13/tutorial-click-anywhere/RELEASE.md`。

## 编辑器音效库试听互斥（2026-10-13，已验收上线）

单文件试听现按最后一次点击替换，处理加载乱序／失败、三连点、暂停／seek、声道淘汰及离页取消；保留正常谱面叠层和循环音。新增16项回归，2785项全量／构建／受影响ESLint通过；真实本机音频时序证明连续试听不重叠、离页停止，控制台干净。用户明确验收并要求发布，实现`03ac1ef`已备份Private；Worker `39c06d1b-c6ad-4f5f-a479-f52730cc8ddb` 于北京时间09:21:54接管100%流量，29项线上HTTP与15个资源哈希通过。线上浏览器创建／截图超时，未完成生产交互和控制台验证；无测试业务写入／迁移，旧域关闭和cron保留。详见TEST_REPORT §2.38与 `ui-audit/2026-10-13/editor-exclusive-audition/RELEASE.md`。

## 编辑器音效库同步首页树（2026-10-13，已验收上线）

用户追加要求同步编辑器音效库的文件树交互与美术，仅更新面板内部。默认收起、官方／用户头像、文件夹层级、粉色选中、键盘与失败重试已实现，保留原试听、拖入／重绑、虚拟列表及停靠／浮窗。2769项全量与构建通过；15项本机浏览器检查、82个面板外节点无布局／样式差异。用户随后明确「符合要求，发布到线上」，实现 `d31d8f9` 已备份Private；Worker `ff0e6445-4daf-47b1-8da1-f6db7bcf55c8` 于08:16:41承接100%流量，29项生产HTTP／资源哈希通过，旧域禁用和cron保留。一次线上截图显示新版，但IAB交互／归档截图／控制台未完成，超时记录保留。具体边界见PROJECT_REQUIREMENTS的VISUAL-04、TEST_REPORT §2.37。

## 首页／个人主页新视觉（2026-10-13，已验收上线）

用户要求两主页按已验收设计落地、保留实际功能与交互，编辑器保持原样；看过实际运行截图后再次明确「符合要求」。首页独立推荐卡取消抽屉并常显官网／下载／编辑器动作；本人／公开主页统一资料头和内容分栏，保留原简介保存、推荐两步表单、收藏／关注、库管理及个人页推荐抽屉。原设计中的新弹窗和收藏页面未引入。需求覆盖关系见PROJECT_REQUIREMENTS的VISUAL-01～03。

实现 `7f196d9` 已备份Private origin/master，Worker `228c746d-dbcd-4071-8855-84de75cfc468` 于北京时间07:44:32承接100%流量。2752项全量、56项最终专项、ESLint、build／产物guard及正式dry-run通过；16项本机浏览器和390px触控模拟通过，编辑器307节点／93按钮与旧包逐字段一致。29项线上HTTP／资源哈希全过，旧域保持关闭，cron保留；发布后IAB标签/DOM读取超时，未取得线上运行截图及控制台，不冒称线上浏览器通过。无后端、迁移、生产业务写入或编辑器源码改动；证据与边界见TEST_REPORT §2.36。

## 旧域已停用（2026-10-13）

用户要求关闭旧域。`workers_dev=false`、`preview_urls=false` 已上线，旧 `osu-sound-library.ppysb.workers.dev` 及版本预览均关闭，唯一正式入口为 `https://hitsoundbox.com`；覆盖本文下方历史保留旧域记录。旧域编辑器恢复入口也关闭，不自动迁移浏览器缓存。提交 `9d3f22b`／Worker `b837611d-9315-4f63-b7cf-10b28c7e6cdf`，北京时间00:42:17部署、100%流量；Cloudflare设置核验、13项生产HTTP及29项针对性测试通过，资源无更新，D1/R2及cron保留。证据见TEST_REPORT §2.35和 `ui-audit/2026-10-13/old-domain-disable/`。

## 安全修复（2026-10-13，已授权上线）

用户要求修复DeepSec检查后确认的两项问题并上线。实现 `d2055a8`，Worker `85b56d7f-ebc8-46b4-a451-b82e7bdca40f` 于北京时间00:30:26发布、100%流量；新旧域、15分钟cron保留。正式域边缘强制HTTP→HTTPS，静态／API／旧缓存统一30日HSTS；云地图在打包、保存、发送、恢复及接收共用引用/字节/JSON复杂度边界，保留正常重复SHA、raw及缺失缓存兼容。超限明确拒绝，不清理旧云数据。独立复审补齐保存与恢复预算一致性。

2746项单测、196项真实workerd、build/typecheck/受影响ESLint和dry-run通过。线上64项只读HTTP／资源哈希全过，真实首页／编辑器正常且warn/error为空。没有生产上传、发送／接收、云保存或迁移测试；详细限制、证据及回退边界见AGENTS对应节与TEST_REPORT §2.34。

## 准确率百分比修复（2026-10-12，已验收上线）

个人主页及公开主页统一把osu!原始0～1比率转为两位小数百分比。实现 `dcdd13c`，用户截图验收后明确要求发布；HEAD `c4bde17`／Worker `231733d6-84f4-4875-aab9-f4cddc7801ec`于北京时间23:57:13上线，100%流量，新旧域及15分钟cron保留。204文件／2717项、build、相关ESLint、195／195smoke及18组本机浏览器验证通过；发布前dry-run及正式资源guard通过。生产30项HTTP／资源哈希通过，真实公开主页原始0.994054显示 `99.41%`。3条Cloudflare统计脚本CSP拦截消息已保留，其他页面异常为空；未修改CSP或做生产业务写入。证据见TEST_REPORT §2.33与 `ui-audit/2026-10-12/profile-accuracy/production-*`，回退参照上一 `b2b64d6a`。

## hitsoundbox.com 域名绑定（2026-10-12，已上线并完成真实登录）

正式站点改为 `https://hitsoundbox.com`，根域已通过阿里云NS委派到Cloudflare并绑定现有Worker。旧workers.dev保留，D1/R2和前端布局／资源继续复用。Worker、osu!应用70202、Vercel生产中继的OAuth回调已统一为新域 `/api/auth/osu/callback`，中继重新部署READY，项目外本机备用回调亦同步。旧域登录入口先302到新域再写state Cookie；旧域既有会话及 `/editor` 保留，旧域IndexedDB／localStorage不会自动迁入新域。

实现 `2b139c3` 已push既有Private origin/master。203文件／2709项、build（66文件／50正式public）、编辑器及新增鉴权测试ESLint、cloud typecheck、195／195smoke及dry-run通过。Worker `b2b64d6a-b8da-4d0d-8508-44a1131a0e01`／部署 `2af75c84-6d86-4e02-b81a-7ead626111fa` 于北京时间23:25:14上线、100%流量，15分钟cron与新旧域入口均保留。

30项生产HTTP及真实IAB首页／编辑器检查通过；新域OAuth经osu!回到 `/editor`，首页显示 `[Hatsune Miku]`，真实登录完成。`/api/me` 顶层导航被浏览器阻挡，不宣称直接读取其登录JSON；一次工具超时恢复后完成。未导入测试素材、云保存或迁移。最终截图／浏览器日志已保存，warn／error为空；证据及边界见 `ui-audit/2026-10-12/domain-binding/VERIFICATION.md`、TEST_REPORT §2.32。登录回退必须同步三处回调并保留地图发送pin，历史eu.org等待任务不再代表当前主域迁移目标。

## 折返滑条尾圈修复（2026-10-12，已验收上线）

尾圈渲染原先固定在路径远端，导致偶数段滑条结束后动画出现在折返点；现按spanCount奇偶与球最终落点一致，编辑／游玩同修，既有动画时长、节点时间与音效保持。202文件／2688项、build、编辑器ESLint及40个真实Canvas边界帧通过，实际本机生产构建导入／seek／连续播放核验完成。截图与边界见 TEST_REPORT §2.31及 `ui-audit/2026-10-12/slider-tail/`。

用户于2026-10-12看过实际编辑器截图后回复「符合要求」，随后要求「发布」。HEAD `7f947ae`／Worker `f624ae0d-6b41-48e9-926d-c5ee3324160e` 于北京时间21:57:38上线、100%流量、15分钟cron保留；33项只读HTTP与实际线上编辑器核对通过，warn／error为空，初始自动化超时拆分调用后恢复。资源与验收包一致，未上传测试素材或执行生产登录、测试导入、云保存、迁移。

## 编辑器地图发送（2026-10-12，已验收上线）

用户已确认任意云端版本发送、osu! ID／名字查找、全站接收弹窗、独立本机副本、未保存替换确认和７天快照保留。新增文件菜单「发送给玩家／收到的地图」，拒收／稍后／重试及帮助同步。后端pin保护原版删除与历史淘汰后的快照，身份／状态／限流／原子上限与故障清理均已验证；前端先准备全部资产再同步切换，取消／失败保护原图，后台确认限时且不阻塞收件箱。

202文件／2680项、build、相关ESLint、cloud typecheck、真实workerd195／195及正式dry-run通过；16组本机双账号实际浏览器场景通过，API为隔离模拟，音轨／背景／音效／多难度及390px弹窗验证完成。截图、复现脚本和边界见 `ui-audit/2026-10-12/map-transfer/VERIFICATION.md`、TEST_REPORT §2.30。用户明确回复「符合要求」后选择「发布地图发送功能」；发布HEAD `3273e0d`／Worker `88e5d6be-5414-4c0a-bae0-97518e1239a9` 于北京时间20:35:13上线、100%流量、15分钟cron保留，31项生产只读HTTP与25项实际匿名浏览器检查通过。没有手工生产迁移、生产登录／两账号收发／上传或云保存测试。真实发送后不能直接回退不认识新pin的旧Worker，撤回界面时也须保留新存储保护与清理逻辑。

15分钟边界采样末轮及复核首轮无响应，随后两轮8项恢复、代理健康200；未定位故障层级，原始失败记录保留，不能把观察窗口称为全通过，详见§2.30。

## 隔离再次自检补漏（2026-10-12，已授权上线）

「再次自检」补修正式CLI覆盖上传目录／入口、本地远程别名／组合／点号及隧道、排程诊断Map残留和额外无引用脚本。198文件／2639项、build、ESLint及正式dry-run通过，资源和CSS保持；正式排程／音频／布局不变。后端业务及生产数据未改，上一轮191smoke/typecheck沿用。用户明确选择「发布这次补漏」后，HEAD `6168caa`／Worker `551cf8f0-c84c-4c2d-af2a-e3eab3c7ab05` 于北京时间17:25:23上线、100%流量、15分钟cron保留。32项只读HTTP及实际编辑器加载通过，现役资源哈希一致、recentScheduled等DEV标识为空，测试素材未提供、假登录404；正式导入和中央标记保留，warn／error为空。未执行生产测试导入／上传、登录、云保存或迁移；详见 TEST_REPORT §2.29及SELF_RECHECK.md。

## 本地测试与生产隔离（2026-10-12，已授权上线）

用户要求测试内容不进入上线包、本地和正式环境分开。实际确认测试谱面／探针文件未部署、假登录404，但生产前后端bundle有隐藏开发实现。现正式编译剔除测试导入／合成音轨／本地音频入口／诊断状态／假登录；Vite只复制登记的50个正式文件，构建与发布增加实际产物guard。开发独立wrangler.dev.toml／dist-dev、本机绑定显式remote=false；wrapper阻止开发配置部署及远程命令；种子脚本仅HTTP loopback且不跟随跳转。本机195文件／2563项、build、受影响ESLint、cloud typecheck、191／191smoke及生产dry-run通过；正式静态资源和CSS哈希保持。详见 `TEST_REPORT.md` §2.28，发布状态以该节最新证据为准。

实现 `5660eca` 已备份至Private仓库。首次审批拒绝后用户明确选择「发布这份隔离修正」；发布HEAD `9c2a63f`／Worker `a45a9b3e-95a8-43a8-b23b-2197f090da48` 于北京时间16:08:33上线，100%流量、15分钟cron保留。30项HTTP通过，全部现役JS／CSS哈希一致、DEV标识为空；测试资源未返回测试内容、假登录404。实际编辑器开发入口移除、正式导入及中央定位条保留、warn／error为空；本轮没有生产测试导入、上传或云保存。截图中的此前浏览器本机缓存不等于云端发布素材。

## 时间轴中央定位条（2026-10-12，已验收上线）

用户要求定位条按ppy独立固定于中央、内容随时间滚动，保留无关功能与布局；实现 `402a060`，本机190文件／2476项、build、编辑器ESLint及540帧测量通过。用户先回复「符合要求」后要求「发布」，发布HEAD `d3b9f0c`／Worker `6686538a-d970-424e-b34a-830027ba056c` 于北京时间14:46:12上线、100%流量。16项生产只读HTTP、6个资源与验收版逐字节比较及实际编辑器本机合成谱面导入／播放／末尾暂停通过，中央误差0px、浏览器warn／error为空。无后端或迁移变化，回滚参照 `cc3f118a-939e-465f-9fd9-ff506c151ed5`；详见 `TEST_REPORT.md` §2.26／§2.27。

## 电脑端保持原样修正（2026-10-11，已验收上线）

用户在设备适配上线后明确要求电脑端前端逻辑保持原样。本机已对照真正 `989bd7b` 恢复电脑布局、浮窗、时间轴、底栏、提示、音量、菜单／历史、全屏、引导及公共页面行为；手机／平板增强统一限定于 `(hover: none) and (pointer: coarse)`，电脑窄窗口仍走原实现。

184文件／2422项、build及受影响eslint通过；6个电脑尺寸×9状态共54对实际旧版比较一致，公共区3尺寸21场景900节点同样零差异；手机编辑器22项、公共区4项与引导14场景复核通过，本机证据见 `TEST_REPORT.md` §2.17。用户对实际截图明确验收并授权发布后，代码 `40206b8`／Worker `71c33b16-6595-46a6-aeaa-e070eb0846e0` 于北京时间15:15:43上线、100%流量，15分钟cron保留。16项真实HTTP、55项编辑器断言、15组公共页面检查通过，最终页面／控制台／失败请求及生产写请求均零；详见§2.18。真机、Safari和软键盘仍未验证。

## 设备适配（2026-10-11，已验收上线；电脑部分后续撤回）

以下为已发布 `77d0067` 的历史记录；本机后续纠正以上节为准。

最新本机完成手机／平板／桌面适配：小屏编辑面板以标签放在物件区下方或右侧，桌面浮窗保留且物件区避让；状态提示和展开底栏不遮挡物件。旋转保持Canvas、工程、面板状态与保存布局。手机原生全屏后请求横屏，退出释放锁，不支持的平台提示手动旋转。导航、工具栏、菜单／历史、音量、共享窗口、个人页和六步引导同步适配。

离页意图即取消在途全屏请求，避免退场动画中的迟到锁定；后台小屏顶部分页、图表缩放与用户筛选／分页换行同步修正，管理业务不变。

183文件／2409项、build及受影响eslint通过；13尺寸117状态的分阶段布局矩阵、26编辑器交互、14引导场景及后台4尺寸12状态完成本机验证，见 `TEST_REPORT.md` §2.15。本机API为模拟；方向锁及延迟取消经模拟API、原生全屏实际调用。用户已截图验收并明确授权发布，代码 `77d0067`／Worker `a549bb2d-ee02-4371-97ab-611d22681a4c` 于北京时间14:42:17上线、100%流量，15分钟cron保留。真实生产16项HTTP、四尺寸42项编辑器断言及四尺寸12组首页／帮助／公开个人页检查通过，最终控制台／页面／失败请求和生产写请求均零。实际Edge原生全屏、拒绝方向锁后的手动旋转提示和退出已核验，见§2.16；仍未验证Android／iPhone真机、Safari或软键盘。

## 本轮整改（2026-10-10，已上线）

- 首页重组及谱面链接调取已截图验收并获明确授权发布，功能提交 `2d799b1`／`0da8c91`、最终视觉修订 `9b1a275`；181文件／2351项vitest、build、受影响ESLint及cloud typecheck通过，186／186后端smoke通过，真实下载／导入／恢复验收见 `TEST_REPORT.md` §2.8／§2.9。当时生产为 `9b1a275`、Worker `9f33ee3f-fb1b-43e2-a8fe-52f6b01eb80e`，发布与线上证据见§2.10；当前快照见下方§2及 `TEST_REPORT.md` §2.12，安全修复记录保留为历史基线。
- 社区页面、社区专属热榜／趋势榜与精选退役；首页上方音效库大卡片内左目录、右试听／下载，下面是推荐谱面大卡片。首页音效波形、时长展示／筛选，以及音效自动连播的全部状态／入口删除；单条试听、下载、收藏、标签仍可用（A/B 对比 10-10 已删），编辑器时间轴波形和推荐谱面试听保留。
- 推荐卡片右侧抽屉含下载无视频包、编辑器打开；用户参考图修订为等高侧栏、两个图标上下布局，从卡片背面向右抽出；接缝按后续方案１修订，展开时右侧圆角平滑变直、外边框连续，封面右缘柔和渐隐到抽屉底色，收起恢复圆角及完整封面。键盘聚焦可显示且不滚动内部图片，触屏直接采用贴合外观，已验收上线，详见 `TEST_REPORT.md` §2.9／§2.10。官方目录始终第一、用户直接分类、展开才加载；普通库详情／上传／审核／版本／个人主页及旧／新音频路径继续兼容，`/community/<id>/…` 仍是音频流。当前页面地址为 `/`、`/editor`、`/me`、`/user/<osu id>`、`/admin`／`/admin/<分页>`；旧 `/community` 回首页，前后端 OAuth 回原页白名单同步移除社区页。
- 编辑器菜单右侧链接框通过浏览器直连 **Sayo（连不上时 osu.direct 备用）** 获取无视频 `.osz`，不经本站 Worker／R2。页面内仅一包暂存，绿色就绪后可加载／删除；换链接或离开时取消并释放未导入包。加载完成后释放包、谱面及资产存入本机 IndexedDB 与基线，离开仍保留；调取／导入不自动存云端，显式保存沿用原流程。成功调取链接历史本机去重最多20条，点框过渡展开、可单删／清空；含难度ID的链接优先选择对应 standard 难度。下载128MiB／90秒、难度解析1MiB／15秒，实际流大小／来源／ZIP结构校验与编辑器解包预算均保留。
- **上线后修订（10-10 / 10-11，均已上线，详见 AGENTS.md「上线后修订」）**：回首页不再重播上次试听（`fd3bdc8`）；删除 A/B 对比（`efa4cdb`）；时间轴转盘头尾圈、选中只有尾圈蓝环（`e511540`）；谱面下载认全部 Sayo 节点并以 osu.direct 备用，CSP `connect-src` 改为 `'self' blob: https://api.sayobot.cn https://txy1.sayobot.cn https://*.sayobot.cn:25225 https://osu.direct https://storage.osu.direct`（`cd61d6a`）。
- （历史，已被上条取代）本轮精确新增 CSP 连接源为 `https://api.sayobot.cn`、`https://txy1.sayobot.cn`、`https://cmcc.sayobot.cn:25225`；完整 `connect-src` 为 `'self' blob:` 加上述三项，无通配，已上线并实际调取成功。`cloud/src/securityHeaders.ts` 同时生成静态 `_headers` 与 Worker 响应；现有 worklet 的 `script-src 'wasm-unsafe-eval' blob:`、内嵌资产 `blob:`、头像／封面／试听的精确 ppy 域名继续保留。详细代码位置及行为边界见 AGENTS.md 上方同名节。

## 1. 项目是什么

osu! 音效素材库网站 + 站内 **osu! Web Sound Editor**（以音效编辑为核心的谱面编辑器，
不是完整地图编辑器；默认音效专注保护几何，物件编辑模式开放圆圈／滑条／转盘、锚点与选区变换，见2026-10-13以后需求）。

- 音效库网站：osu! 账号 OAuth 登录，浏览/搜索/试听、目录树组织、上传
  音效库（多种压缩包）、音效分享、首页推荐谱面、个人主页、管理后台、审核流程。
- 编辑器 `src/editor/`：双模式渲染（editor/gameplay）、.osu/.osz 无损进出、
  音效组/节点级 hitsound 编辑、谱面音效文件表、红绿线编辑、难度切换、云端保存。
  纯前端模块、内核零 React 依赖、vitest 可直测（测试在 `tests/editor/`）。

## 2. 当前状态快照

以下为2026-10-15当前本机与最新已记录生产摘要，不将历史发布或本机验收混为现役部署。本轮已查询生产部署并完成上线验证；详细历史仍保留在前文及TEST_REPORT各节。

| 项 | 值 |
| --- | --- |
| git | 原目录已校正到 `pi/audit-fixes`／`ac9ecbf`（基于 origin/master），备份 ref 为 `backup/pre-audit-20261022`；历史（2026-10-15）发布源34aa1a0已备份Private master，发布树为`codex/timeline-box-ppy-release`，其它未发布工作不混入 |
| 单元／集成测试 | 当前本机混合树243／3470通过；最新精确发布包243／3437通过（§2.61），不能混用两者 |
| 静态检查 | `eslint src tests --no-cache`零错误、零警告 |
| 构建 | 本轮前端build／69文件guard通过；正式Worker沿用§2.58发布证据，本轮未改后端；大chunk提示仍保留 |
| 后端 | 最近发布202项workerd及cloud typecheck通过（§2.58）；本轮前端任务不重跑、不迁移。28项解码预算探针仍为历史证据 |
| 依赖漏洞 | 本会话只读审查阶段根目录与cloud锁文件审计均为0，本轮依赖未改 |
| 生产 | 唯一正式域`https://hitsoundbox.com`，旧域与预览禁用。历史（2026-10-15）外缘框选源34aa1a0、Worker`3631e4a7-cd96-4856-a678-65e35bc9348e`，2026-10-15T12:25:10.556101Z、100%流量、15分钟cron；53项只读HTTP／17资源哈希、匿名Edge六组与日志196条检查通过（§2.61）。其它吸附／胶囊／快捷键仍未发布 |
| 容量与上传 | 普通用户音效库默认50MiB、编辑器默认100MiB；后台范围分别1–102400MiB／1–10240MiB，管理员不限。生产D1只读查询确认两项均无已存覆盖值，采用默认；未做真实账号超额上传探测。音效库按 `.osz` 名称及包内 `.osu` 拒收，覆盖改名绕过；编辑器 `.osz` 导入保留，现有超额内容不主动删除 |

## 3. 目录与运行

```bash
# 项目根：F:\KimiData\kimi\tasks\2026-09-29\20-02-11-60974c33\osu-sound-library
npm run dev        # vite :3000 + 云端 Worker 本地实例（wrangler dev :8787，mock 登录；自动应用本地 D1 迁移）
npm run dev:seed   # 另开终端：灌本地音效并重建索引；mock 登录 /api/auth/mock?username=dev&osu_id=100001&role=superadmin
npm run build && npx vitest run          # 改后必跑（+ npx eslint src/editor tests/editor）

# 部署（必须走包装脚本 + 代理，直接 wrangler 会网络失败）
cd cloud
export HTTPS_PROXY=http://127.0.0.1:7892 HTTP_PROXY=http://127.0.0.1:7892
node wrangler-run.cjs deploy --config "<本文件所在目录绝对路径>/cloud/wrangler.toml"
```

结构：前端 `src/`（React 19 + TS + Tailwind 4 + shadcn/ui + zustand；页面地址经
`src/lib/route.ts`）；编辑器 `src/editor/`；后端 `cloud/src/`（Worker 入口
`worker.ts`；旧 Express `server/` 已删）；测试 `tests/`；构建脚本 `scripts/`。
登录走 Vercel 中继（`cloud/relay-vercel/`；密钥已轮换过一次，流程见 AGENTS.md
「机密与配置」——只改 osu! 后台不改 Vercel 会立即断登录）。

## 4. 子系统现状要点

**编辑器核心（2026-10-07/08/09 大改后）**
- 渲染：ppy/osu 层级（CirclePiece 两层 + overlay 压数字；DrawableSlider 全序）；
  命中爆炸 = 两层小炸（1→1.4R easeOutQuad）+ 数字 65ms 渐隐；editor 白化 700ms 渐隐；
  扁平皮肤（深核心 + combo 色环，`playfield/objectSkin.ts`）；物件外观 = 判定半径 × 0.92；
  combo 数字 = Venera 位图字体（`playfield/numberFont.ts`，em = 半径 × 0.7）。
- 时间模型：双层时钟——原始时钟（beatmap = 音频位置 −21ms）驱动音频/排程；
  **可闻时钟**（`audio/heardClock.ts` + 插值时钟，实测输出延迟）驱动画面/编辑；
  seek 平滑过渡（`seekSmoothly`）。
- 选中模型：首点滑条 = 整选（全节点蓝虚线）；二点 = 部位聚焦（红环；Playfield 点
  重合位置全部叠层节点，时间轴 = 单节点/身子）；物件完全消失后节点环保留、身高亮
  随 body 消失、消失部位 Playfield 不可点（时间轴轨道不受限）、音效操作不受可见性影响。
- 自定义音效：`data.sampleFiles` 谱面音效文件表（ppy LookupNames 查找）；音效组面板
  `BeatmapSamplesPanel`；拖入加入（AddSampleDialog）；应用到物件 + 自动绿线
  （`hitsound/sampleIndexOps.ts`）；红绿线**标签 + 点击浮窗**（timingMarkers +
  TimingPointPopover）+ 细分线 +/−（quickTiming）+ 区域标记（timingMarks，改一条全改）。
- 循环声道：sliderslide / sliderwhistle / spinnerspin 全实现（`hitsound/slideLoop.ts`，
  预取 + 精确排程；spinnerspin 模拟 lazer autoplay 变频）。
- 界面：ppy 式下拉菜单栏（`EditorMenuBar.tsx` + `toolbarLayout.ts`；无设置页）；
  Alt+滚轮音量条（`volume/`）；可拆卡片布局（`layout/`，三卡停靠/浮窗）；
  谱面集难度切换（`beatmap/difficultySet.ts`，整集入库/菜单/整集导出）；
  右键快速加音效（`hitsound/quickHitsound.ts`，「功能」菜单开关，默认关）；
  全屏 + keyboard.lock（`input/browserShortcutGuard.ts`）；帮助集中在「帮助 → 使用帮助」。
- 性能：批量编辑事件合并（`beginBatch/endBatch` + `executeBatch`）；时间显示不进根组件
  state；音效库列表虚拟化（48px 定高）；滑条画布缓存 LRU 上限（2400 万像素）。

**网站/后端**
- 音效库分类（2026-10-10）：Lasse（osu! ID 896613）是普通用户库主，原库保留 ID、收藏及文件路径，名称改为「Lasse 音效库」；45 条 stable 默认皮肤音效为「官方音效库」。首页、编辑器与搜索使用同一身份。**用户明确授权后已上线**（提交 `fe0c9e2`，当时版本 `f0765081-17ac-461c-97a5-0344e3d0532c`）；生产 API 确认库 ID 1 为普通库 / 2442 条、库 ID 2 为官方库 / 45 条，Lasse 用户系统标记为 false。该身份修正版本已完成首页、编辑器实际渲染及旧 / 新音频、下载与旧索引的生产核验。存储兼容及迁移细节见 AGENTS.md「音效库分类」，验证明细见 TEST_REPORT.md §5.1。
- 音效库浏览树：首页与编辑器统一为官方音效库始终第一，普通用户在顶层，用户下直接显示分类，去掉「社区库」与库名中间层。同用户的多个可见普通库按分类路径合并，展开用户时加载全部库；每条音效仍保留各自库的来源 URL 与 `entryKey`，同路径音效不会覆盖。根目录文件显示为「未分类」（分类值仍为 `''`）；同时含直接文件与子目录的分类用「本目录」叶子选择直接文件，保留原分类路径。共享聚合逻辑在 `src/lib/sounds/userLibraryTree.ts`；仅调整浏览树，后端库、库 ID、存储、权限、版本、收藏与统计仍独立保留。
- 云端保存：`cloud/src/editorSaves.ts`（D1 版本 + R2 内容寻址 blob；每文件 20 版；
  本机缓存保留到存进云端；离开守卫 `lib/leaveGuard.ts`）。blob写入按账号／哈希原子预留，正式、进行中和待清理残留统一计量；账号锁和引用／删除门禁保护并发保存，R2确认删除后才释放预算。
- 安全：22 项自检修复（SECURITY_SELF_AUDIT.md）——`canSeeLibrary` 门禁、`requireWriter`、
  `guards.errorResponse`、D1限流、每人配额、CSRF Origin校验。本轮已删除旧会话兼容，cookie原文仅经SHA-256摘要查询／登出；旧明文需重新登录，新会话继续有效。
- **2026-10-10 两阶段安全修复已完成并上线**：8组选项／10项发现全部按已选方案完成，生产代码 `aeccab7`／Worker `d494f4b8-0e93-47b0-9db3-f3373f7da0c8`。发版／恢复的新版本写入UUID不可变候审目录，旧批准版本持续公开，审核通过以CAS原子切换公开指针／索引／版本记录。库主和管理员可预览、试听、下载指定候审提交；取消限库主／超级管理员，匿名候审元数据／音频404；版本通知在批准后发送。后台删换文件采用COW，保持批准历史字节完整，旧无批准引用管理副本和失败写入有界回收，旧Lasse存储兼容。
- 扫描暂存和原包绑定账号，真实字节预留、转正式和取消／过期清理均有账本；确认R2删除后释放，失败保留预留。上传窗口关闭／换包会取消已扫描任务，成功消费后不取消。公开规则统一排除hidden，官方库状态／举报隐藏服务端要求superadmin。试听板白名单 `source`／`path`／`url` 自动剔除额外字段，键名64字符、mapping UTF-8总量64KiB、完整请求128KiB封顶。
- 解压保留多格式支持并在解码过程中限额：非ZIP输入／解码容器32MiB，ZIP单文件100MiB／总1GB／5000项，7z先检查列表再有限提取，大容器提示转ZIP；组件预算不代表Worker全局RSS／CPU硬上限。`0009`／`0010`纯创建，`0011`由运行时安全补列、迁移文件纯创建，生产不要重复ALTER；15分钟cron有界回收。本轮实际本地浏览器核验和全部最终门槛见 `TEST_REPORT.md` §2.7。
- 本机真实中继配置已迁至 `C:/Users/<user>/AppData/Local/osu-sound-library/relay/relay.env`，项目旧文件删除，ACL仅当前用户和SYSTEM、无继承，内容一致性已核对但不记录哈希／值。该安全修复未旋转、未重启真实中继；当时8788未监听，真实OAuth未验证。当时生产为 `aeccab7`／`d494f4b8-0e93-47b0-9db3-f3373f7da0c8`，当前生产见快照表。
- 2026-10-10 安全补充已上线（`14271bc`）：未完成分片任务账号账本及容量预留、逐片独立限流，评论删除统一 `requireWriter`；仅后端安全改动，前端仍为 `index-D8hW61DE.js`。正常请求首次创建 multipart v2 账本表；旧无账本分片任务需重新上传，未进行生产写入漏洞探测。HTTP 证据为 `security-audit/2026-10-10/production-security-release-checks.json`；编辑器实测官方45置顶、Lasse2442下直接目录21／2421，详细边界见 TEST_REPORT.md §2.2。
- 省额度：`run_worker_first` 路径列表（静态资源绕过 Worker）；ETag/304 + 前端缓存；
  匿名不问 `/api/me`（`osl_signed_in` 标记）；播放计数攒批；边缘缓存（`edgeCache.ts`）；
  热点 SQL 集中 + smoke EXPLAIN 守卫（D1 读行事故后）。
- 2026-10-10 数量显示调整：移除全站顶部「已索引」和首页／编辑器目录树数量徽记；搜索统计、底层计数、列表条数和「本目录」保留。全量140文件／2015项、build、编辑器与受影响页面eslint通过。另完成只读额度审计（`quota-audit/2026-10-10/QUOTA_REPORT.md`）：整库详情、同库在途重复请求、搜索、波形预取、下载／备份HEAD等路径有优化空间；本次未实施报告中的后端或缓存建议。
- 随后用户授权额度优化：`8bc765d`／`3d9e7f7` 实施详情合并／会话隔离、按需音频、文件scope搜索及取消、搜索／整库读取限流、HEAD无副作用、登记清单ZIP／低压缩／背压取消、后台短缓存及POST备份、分批清理和用量generation防陈旧回填。149文件／2086项、176/176 smoke及各门槛全绿。`0008_user_storage_cache_v2.sql`幂等无ALTER，运行时兼容v1；ZIP仍按需生成。初次审批拒绝后，用户明确授权上线，版本 `93035434-7d12-4164-8387-517fd45e3f91` 已发布并核验；额度报告及 TEST_REPORT.md §2.4 保存发布证据与边界。
- 已上线基线 CSP：`script-src 'wasm-unsafe-eval' blob:`、`connect-src blob:`（time-stretch
  worklet 与内嵌音效 blob 都依赖）；`img-src` 含 `a.ppy.sh`（头像）/ `assets.ppy.sh`（谱面推荐封面）、
  `media-src` 含 `b.ppy.sh`（谱面推荐试听）——外站只放确切域名；smoke 有断言。新增外站资源必须同步改
  `cloud/src/securityHeaders.ts`（本地 vite dev 无 CSP，问题只在线上暴露）。
- 构建排除开发资源：`scripts/devOnlyAssets.ts`（dist 删 tmp-phase9/ 与 *-probe.html）。
- 页面跳转加载动画（`index.html #page-loader` + `src/lib/pageTransition.ts`；
  新页面必须调 `usePageReady`）；全站弹窗过渡动画（`anim-*` + `usePresence`）。

## 5. 进行中的任务


> **2026-10-12覆盖说明**：用户已选择 `hitsoundbox.com` 且已上线。以下eu.org申请及“通过后执行”仅保留历史记录；即使审核通过，也不得自行替换现域，后续换域须用户另行要求。本轮没有撤销或操作eu.org申请。

- **换绑 `soundbox.cn.eu.org`**（国内可访问；workers.dev 被 DNS 污染）：
  新申请编号 `20261008154229-arf-35420`（2026-10-08 提交，人工审核中；旧
  `soundbox.eu.org` 申请 `20261003151652-arf-62056` 并行等，哪个先过用哪个）。
  复查：`https://cloudflare-dns.com/dns-query?name=soundbox.cn.eu.org&type=NS`。
  2026-10-11本轮复查：两个域名NS查询仍都是Status 3（NXDOMAIN），尚未生效；DNS结果本身不能确认申请审核状态。
  **通过后按 AGENTS.md「进行中的任务」5 步执行**（zone 激活 → Worker 绑自定义域
  → 改 OAuth 回调（osu! 后台 + wrangler.toml 同步）→ 中继域名校验 → 国内多地拨测）。
- 明确不做：follow points；安全项M9中继架构保持原选择。扫描暂存uploadId的旧L4取舍已由本轮账号绑定、原子预留和删除确认后释放替代，修复已上线。

## 6. 工作约定（用户要求，务必遵守）

- 从模糊需求主动推演完整问题与解决方案，参考作为约束；按完整目标理解授权，用户未逐项点名的必要配套主动实施并验证，不只提出建议。区分已确定／合理推断／尚未确定，真正的关键歧义、产品取舍、新目标或不可逆／数据丢失风险才确认，完整规则见 `PROJECT_REQUIREMENTS.md`。
- 全程中文回复、全角标点；git 提交信息中文；分阶段实施，每阶段可运行可回退。
- **改后三门槛全绿才提交**：`npx vitest run` + `npm run build` +
  `npx eslint src/editor tests/editor`；部署后必须实测（curl 冒烟 + 浏览器）。
- TDD：先写测试看红再实现；不许只改 UI 不改真实数据逻辑；ppy/osu 机制为铁律。
- 渲染类改动浏览器实测前必须**整页刷新**（vite HMR 对 canvas 类实例引用可能失效）。
- hitcircle 缩放永远绑定 hitcircleoverlay（圆圈/滑条头/折返/尾 = 两层一个整体）。
- 不破坏音效库既有功能；必须修改旧功能时先说明「原功能/修改原因/修改方式/可能影响」。
- 新增页面地址：`src/lib/route.ts` 与 Worker `safeNextPath` 两边白名单一起改；
  新查询先想 D1 读行数（双列 WHERE 要有双列索引）；新写后端沿用第 4 节安全机制。

## 7. 文档地图

| 文件 | 内容 |
| --- | --- |
| `PROJECT_REQUIREMENTS.md` | 已确认功能、参考存档、交互规则、历史覆盖关系及修改边界；开始修改前阅读 |
| `AGENTS.md` | **权威细节源**：架构、目录速览、布局、命令、机密、进行中任务、工作约定 |
| `TEST_REPORT.md` | 门槛与规模、验证方式、测试速查、键位表（33 动作）、已知遗留 |
| `SECURITY_SELF_AUDIT.md` | 历史22项自检、本轮8组选项／10项发现修复状态与后续必须沿用的机制 |
| `EDITOR_FEATURE_AUDIT.md` | 编辑器从完整地图编辑器收缩为音效编辑器的审计（历史） |
| `OFFSET_SYNC_AUDIT.md` / `AUDIO_TIMELINE_SYNC_AUDIT.md` | 时间模型调查过程记录（结论以 AGENTS.md「时间模型」为准） |
