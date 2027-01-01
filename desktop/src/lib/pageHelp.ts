import type { View } from '@/store';
import type { HelpDialogSection } from '@/components/HelpDialog';

export type PageHelpView = Exclude<View, 'editor'>;

export interface PageHelpEntry {
  title: string;
  intro: string;
  sections: HelpDialogSection[];
}

/** 将「查看自己公开主页」的 user 路由统一映射为 profile，使帮助内容与实际渲染页面一致。 */
export function resolveHelpView(
  view: View,
  viewUserId: number | null,
  osuId: number | null,
): View {
  return view === 'user' && osuId !== null && viewUserId === osuId ? 'profile' : view;
}

export const PAGE_HELP_CONTENT: Record<PageHelpView, PageHelpEntry> = {
  library: {
    title: '音效库 · 使用方法',
    intro: '并行加载官方内置音效、社区音效目录与玩家推荐谱面，连接失败时可独立重试。',
    sections: [
      {
        id: 'browse',
        title: '浏览与试听',
        items: [
          {
            term: '音效目录',
            desc: '官方音效库随客户端内置并置顶，离线即可直接试听；社区音效按「用户 → 分类」合并目录浏览，点开末级文件夹加载音效列表（窗口较窄时可点目录按钮展开）。',
          },
          {
            term: '全站搜索',
            desc: '按 Ctrl+K 或点顶部搜索框，可同时查询音效、音效库、玩家、站内推荐与 osu! 官网谱面，支持曲名、歌手、谱师、官方标签与曲风（如「电子」「rock」）。官网与站内结果分组加载、独立重试；「音效筛选」只过滤音效与音效库。',
          },
          {
            term: '音效列表',
            desc: '点击播放键试听，支持按文件名过滤与排序，可下载或收藏（需登录）。',
          },
        ],
      },
      {
        id: 'community-and-nav',
        title: '推荐与侧栏工具',
        items: [
          {
            term: '玩家推荐谱面',
            desc: '下方卡片可试听玩家推荐的谱面，点击推荐人头像或名字查看其主页，底部可直接打开官网、下载无视频谱面或在编辑器中打开。添加和管理自己的推荐请前往个人主页。',
          },
          {
            term: '侧栏导航与账号',
            desc: '悬停左侧边栏即可展开：上方切换音效库、编辑器与本地谱面库，下方打开更新日志与设置；点击底部头像菜单可登录 osu! 账号、打开个人主页，以及访问帮助、快捷键与检查更新；顶部铃铛查看未读通知。',
          },
          {
            term: '试听音量',
            desc: '按住 Alt + 滚轮调整主音量，音量浮窗显示时可直接滚动调节对应声道。',
          },
        ],
      },
    ],
  },
  beatmaps: {
    title: '本地谱面库 · 使用方法',
    intro: '扫描并缓存本机 osu! Songs 谱面目录，结合 osu!.db 高速筛选、本地试听并一键在编辑器中打开。',
    sections: [
      {
        id: 'directory-and-search',
        title: '目录与检索',
        items: [
          {
            term: '自动检测与缓存',
            desc: '可切换 osu! Songs 和客户端本地保存目录。保存后对应目录会重新扫描。未指定 osu! Songs 时会自动检测，也可点击「选择文件夹」手动指定（或在「设置」中配置）。索引引擎结合本地 .osu 与 osu!.db 建立缓存，再次打开先瞬时载入列表再后台静默增量同步，也可随时点击「重新扫描」。',
          },
          {
            term: '筛选语法（Ctrl+K）',
            desc: '按 Ctrl+K 聚焦搜索框，支持关键词与多条件组合，例如 artist="Hatsune Miku" creator=mapper ar>=9 bpm>=180 stars>=5 status=ranked played=false；点击工具栏「筛选语法」查看完整字段说明。',
          },
          {
            term: '玩法、状态与排序',
            desc: '工具栏提供玩法、谱面状态筛选与 8 种排序方式（标题、曲师、谱师、BPM、时长、星级、最近添加、最近修改），筛选与排序偏好会自动保存。',
          },
        ],
      },
      {
        id: 'browse-and-open',
        title: '浏览与打开',
        items: [
          {
            term: '展开难度与试听',
            desc: '点击谱面卡片展开全部难度并查看星级色标；点击封面上的播放按钮即可本地试听音乐（切换页面自动停止）。',
          },
          {
            term: '详情与在编辑器打开',
            desc: '右侧展示所选难度的 AR / CS / OD / HP、BPM、时长、状态与游玩记录；双击任意难度或点击「在编辑器中打开」，客户端会自动打包同音频谱面集并定位到该难度。',
          },
        ],
      },
    ],
  },
  profile: {
    title: '个人主页 · 使用方法',
    intro: '管理你的账号信息、音效库、收藏与推荐谱面，浏览自己的官网谱面。',
    sections: [
      {
        id: 'account-and-libraries',
        title: '账号与音效库',
        items: [
          {
            term: '账号信息',
            desc: '展示头像与 osu! 数据（PP、排名、准确率、地区），可跳转 osu! 官方主页；需要同步最新账号状态时，可在左侧边栏底部账号菜单点「刷新账号状态」。',
          },
          {
            term: '个人简介',
            desc: '在左侧「关于我」编辑并保存公开显示的自我介绍。',
          },
          {
            term: '我的音效库',
            desc: '卡片下方可编辑信息、管理库内文件、管理版本、更换封面或删除音效库；尚未上传过音效库时，可在此直接上传 .zip / .rar / .7z / .tar 音效包。',
          },
        ],
      },
      {
        id: 'favorites-and-beatmaps',
        title: '收藏与谱面',
        items: [
          {
            term: '我的收藏',
            desc: '左侧集中显示收藏的音效库与音效文件：音效文件可直接试听、下载或取消收藏，点击文件名跳转到对应目录；音效库也可一键打开或取消收藏。',
          },
          {
            term: '收藏谱面',
            desc: '独立卡片列表提供试听、官网链接、下载无视频谱面和编辑器入口；点击爱心取消收藏，不会删除原谱面。',
          },
          {
            term: '谱面推荐',
            desc: '粘贴 osu! 谱面链接即可添加推荐，可随时修改推荐语或删除自己的推荐；首页「玩家推荐谱面」会展示大家推荐的谱面。',
          },
          {
            term: '官网谱面',
            desc: '分栏显示你的 Ranked、Pending、客串谱面与坟图，无对应作品时自动隐藏该栏。支持试听、收藏、下载或在编辑器中打开。',
          },
        ],
      },
    ],
  },
  user: {
    title: '用户主页 · 使用方法',
    intro: '查看其他玩家的公开资料、音效库与谱面作品。',
    sections: [
      {
        id: 'profile-and-libraries',
        title: '资料与音效库',
        items: [
          { term: '公开资料', desc: '查看对方头像、osu! 数据与简介；登录后可关注该用户，或点击链接跳转其 osu! 官方主页。' },
          { term: 'Ta 的音效库', desc: '展示该用户公开的音效库，点击即可前往音效库浏览分类并试听。' },
        ],
      },
      {
        id: 'beatmaps-and-recs',
        title: '谱面作品与推荐',
        items: [
          { term: 'Ta 的推荐', desc: '该用户推荐过的谱面列表，支持试听、收藏、下载或在编辑器中打开。' },
          { term: '官网谱面', desc: '分栏显示该用户的 Ranked、Pending、客串谱面与坟图，空栏自动隐藏；更多作品可点击加载更多。' },
        ],
      },
    ],
  },
  changelog: {
    title: '更新日志 · 使用方法',
    intro: '查看从项目初期到现在的功能变化与体验改进。',
    sections: [
      {
        id: 'search-and-filter',
        title: '查找与浏览',
        items: [
          { term: '搜索更新', desc: '输入功能名或关键词即可检索全部历史记录，并可按「新功能」「体验改进」「问题修复」筛选。' },
          { term: '按月与日期跳转', desc: '可按月份筛选，或点击左侧历史日期导航直接滚动定位到当天；选择「项目初期」查看首批留存记录。' },
          { term: '加载更多', desc: '默认先显示较新的记录，点底部按钮继续展开更早条目；搜索会覆盖全部记录，不受当前展开条数限制。' },
        ],
      },
      {
        id: 'time-and-history',
        title: '时间与历史',
        items: [
          { term: '时间说明', desc: '统一采用北京时间。有确切上线时刻的条目显示上线时间；仅有留存时刻的标注记录时间；无时刻记录会明确注明。' },
          { term: '历史功能', desc: '旧条目反映当时版本的功能形态，部分功能后续可能已调整或替代，具体以较新记录及当前界面为准。' },
        ],
      },
    ],
  },
  settings: {
    title: '客户端设置 · 使用方法',
    intro: '管理显示与外观、消息通知、下载源偏好与本地 osu! 资源目录。',
    sections: [
      {
        id: 'window-and-look',
        title: '显示与外观',
        items: [
          {
            term: 'FPS、主题光标与动效',
            desc: '可分别开关右下角实时帧率（FPS）显示、程序内粉色弹性主题光标、左侧导航栏展开过渡动画、性能模式以及本地谱面库封面加载；点击右上角「恢复默认」会还原显示与外观项，但保留已配置的本地目录与窗口尺寸。',
          },
          {
            term: '全屏与窗口尺寸',
            desc: '任意页面按 F11 可随时切换无边框全屏；手动拖拽调整窗口尺寸也会自动保存到本机 settings.json。',
          },
        ],
      },
      {
        id: 'local-resources',
        title: '本地资源与信息',
        items: [
          {
            term: '本地 Songs / Skins 目录',
            desc: '分别配置「本地谱面库」读取的 osu! Songs 目录与编辑器读取的 osu! Skins 目录，均支持自动检测或手动选择；更新 Skins 目录后会立即同步到编辑器「自定义皮肤 → osu! 本地皮肤」。',
          },
          {
            term: '运行信息与数据目录',
            desc: '页面底部展示客户端版本、本地回环服务地址、用户数据目录（默认 %LOCALAPPDATA%\\HitsoundBox）与云端地址。',
          },
        ],
      },
    ],
  },
  admin: {
    title: '管理后台 · 使用方法',
    intro: '站点运营与审核管理入口（仅管理员账号可在左侧边栏底部账号菜单进入）。',
    sections: [
      {
        id: 'content-ops',
        title: '内容与审核',
        items: [
          { term: '音效库与审核队列', desc: '浏览全站音效库、切换可见状态，并在审核队列中预览待审版本后批准或驳回。' },
          { term: '文件、举报与评论', desc: '按路径或库 ID 检索文件，点击文件名试听。仅超级管理员可修改官方覆盖文件，官方基础文件只读。举报和评论可在各自分页处理。' },
        ],
      },
      {
        id: 'users-and-system',
        title: '用户与系统',
        items: [
          { term: '用户与角色管理', desc: '管理账号状态（正常 / 警告 / 暂停 / 封禁）与日志追踪；如桌面端登录身份变更，可点击重新验证账号。' },
          { term: '运营设置与备份', desc: '超级管理员可在运维中心查看维护记录和抽检音频，也可调整站点开关、查看存储占用、清理临时文件与执行元数据备份恢复。' },
        ],
      },
    ],
  },
  modqueue: {
    title: 'Mod Queue · 使用方法',
    intro: '浏览全站公开队列或管理自己的 Mod Queue，支持 osu! 谱面链接与 .osz 压缩包投稿。',
    sections: [
      {
        id: 'browse-and-submit',
        title: '浏览与投稿',
        items: [
          { term: '大厅与直达链接', desc: '大厅展示公开上架的队列，支持搜索与「仅看开启中」筛选；未上架大厅的队列仍可通过直达链接或个人主页访问。' },
          { term: '投稿方式与限制', desc: '仅登录用户可投稿，支持 osu! 谱面链接或 ≤50MB 的 .osz 压缩包（不支持单独 .osu）；单队列每人同时最多 3 张待阅。' },
        ],
      },
      {
        id: 'owner-workflow',
        title: '队列主审图流程',
        items: [
          { term: '自动标为已阅', desc: '队列主点击「在编辑器打开」后会自动将该投稿移入「已阅」选项卡，并通知投稿人。' },
          { term: '隐私与文件清理', desc: '可自由调整大厅展示、列表可见性与待阅上限。未过期的 .osz 文件可凭链接公开下载，移入已阅后保留 14 天、未阅最长 30 天。' },
        ],
      },
    ],
  },
};
