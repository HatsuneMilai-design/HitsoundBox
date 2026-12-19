import { profileView } from '@/lib/route';
import { useDeviceAdaptation } from '@/lib/useDeviceAdaptation';
import { useState } from 'react';
import { CircleHelp } from 'lucide-react';
import { useStore, type View } from '@/store';
import { TUTORIAL_RESTART_EVENT, isTutorialPage, resetTutorial } from '@/lib/tutorial';
import { HelpDialog, type HelpDialogSection } from '@/components/HelpDialog';
import { usePresence } from '@/lib/usePresence';

/**
 * HelpButton — 右下角固定帮助按钮（与一次性教程独立，随时可点、不限次数）。
 * 点击弹出「当前页面」的使用方法说明，内容随 store 的 view 切换。
 * z-index 低于教程遮罩（9999），教程激活时自然被压在暗化层下。
 */

interface HelpSection {
  heading: string;
  text: string;
}

const HELP_CONTENT: Record<Exclude<View, 'editor'>, { title: string; intro: string; groups: [string, string]; sections: HelpSection[] }> = {
  library: {
    title: '首页 · 使用方法',
    intro: '首页并行加载音效目录和玩家推荐，准备完毕后一起显示；连接失败时可以独立重试。',
    groups: ['浏览与试听', '工具与上传'],
    sections: [
      { heading: '音效目录', text: '官方音效库始终置顶；其他音效按「用户 → 分类」浏览，同一用户的多个库合并目录。手机先点目录按钮展开，选择末级文件夹后即可试听；关闭按钮或 Esc 可收起目录。' },
      { heading: '全站搜索', text: '页面顶部可查音效、音效库、玩家及谱面；站内谱面和 osu! 官网谱面分组展示，支持曲名、歌手、谱师、官方标签和曲风，如「电子」或「rock」。官网结果自动查询并独立加载更多，连接失败可重试，不阻塞站内搜索。音效筛选只影响音效和音效库。谱面卡片可试听、收藏、下载并打开编辑器。' },
      { heading: '音效列表', text: '音效列表中点播放键试听；可下载或收藏（需登录），点工坊编辑按钮可读取该音效并编辑独立副本，不覆盖源库。' },
      { heading: '玩家推荐谱面', text: '下方卡片可试听玩家推荐的谱面，点击推荐人的头像或名字可查看其主页，底部常显官网、下载与编辑器打开按钮。添加和管理自己的推荐，请前往个人主页。' },
      { heading: '音量与上传', text: '按住 Alt + 滚轮调整主音量，音量浮窗显示时可直接滚动调节对应声道；「上传音效库」支持 .zip / .rar / .7z / .tar 等压缩包（不支持 .osz 谱面包）。相同文件内容会复用站内音效，保留你的文件名与目录，并标注可查看的来源音效库和库主；来源表示站内引用关系，不代表原作者。' },
    ],
  },
  profile: {
    title: '个人主页 · 使用方法',
    intro: '管理你的账号信息、音效库与收藏，浏览自己的官网谱面。',
    groups: ['账号与音效库', '收藏与谱面'],
    sections: [
      { heading: '账号信息', text: '头像与 osu! 数据（PP、排名、准确率）展示，可跳转 osu! 官方主页。' },
      { heading: '个人简介', text: '编辑并保存公开显示的自我介绍。' },
      { heading: '我的音效库', text: '卡片下方可编辑信息、管理版本、更换封面或删除音效库。' },
      { heading: '我的收藏', text: '侧栏音效文件可直接试听、下载或取消收藏，点文件名打开所在目录；音效库也可打开或取消收藏。' },
      { heading: '收藏谱面', text: '独立卡片列表提供试听、官网、下载无视频谱面和编辑器入口；点击爱心取消收藏，不会删除原谱面。' },
      { heading: '谱面推荐', text: '在这里粘贴 osu! 谱面链接添加推荐，也可删除自己的推荐；首页会展示大家推荐的谱面。' },
      { heading: '官网谱面', text: '分栏显示你的 Ranked、Pending、客串谱面与坟图，没有对应谱面时隐藏该栏。可以试听、收藏、下载或在编辑器里打开，数量较多时点击加载更多。' },
    ],
  },
  user: {
    title: '用户主页 · 使用方法',
    intro: '查看其他用户的公开资料与分享。',
    groups: ['资料与音效库', '谱面作品与推荐'],
    sections: [
      { heading: '公开资料', text: '头像、osu! 数据与简介；可关注该用户或跳转其 osu! 官方主页。' },
      { heading: 'Ta 的音效库', text: '该用户公开的音效库，点开可浏览分类并试听音效。' },
      { heading: 'Ta 的推荐', text: '该用户推荐过的谱面列表。' },
      { heading: '官网谱面', text: '分栏显示该用户的 Ranked、Pending、客串谱面与坟图，空栏自动隐藏；卡片支持试听、收藏、下载和编辑器打开，更多作品可继续加载。' },
    ],
  },
  workshop: {
    title: '音效工坊 · 使用方法',
    intro: '分别调音，安排起始时间与声像，再保存整个工程或导出成品。',
    groups: ['多音效与调音', '保存与导出'],
    sections: [
      { heading: '添加、切换与复制', text: '可一次导入多个文件，或从钢琴、古典／电吉他、小提琴、真实鼓组及站内音效库添加，最多16条。点击完整波形卡片，在右侧琴键下方调整当前音效；琴键和调整区是独立面板；右侧高度适配可视区域，仅音效调整内部滚动，琴键始终保留。复制保留素材和当前调音，副本可独立修改。自选文件每份最多20 MiB、15秒，站内库与内置采样最多30秒。乐器按原音中心键载入，试听与导出一致；每次仅载入选中的原音，不运行SFZ音源程序。' },
      { heading: '独立调音与试听', text: '每条独立保留裁剪、音高、包络、效果器和音量，参数撤销和重做只影响当前音效。顶部的结构撤销可恢复增删、换素材、排序和加入组合等操作。卡片内成品／旁路试听单条，上方组合成品／组合旁路试听勾选后的整体。每条音量影响成品；试听音量只改变监听。' },
      { heading: '起始偏移与声像', text: '起始偏移决定这条声音在组合中何时开始，单位毫秒，最多10秒；单项WAV和独立打包仍从零开始。声像调整左右位置，应用于单条及组合的试听与成品，居中保留原立体声。' },
      { heading: '琴键与 MIDI', text: '点击琴键或用 A W S E D 等按键弹奏当前音效，加减切换八度；各音效保留自己的导出音高。可选连接 Web MIDI。Esc、切页或失焦停止声音。' },
      { heading: '保存和打开完整工程', text: '点“工程”可导出或导入包含全部原始素材、参数和排列的工程文件。登录后可保存私人云工程快照，之后重新打开；打开前需确认替换当前组合，读取失败会保留当前制作。新保存不会覆盖旧工程。' },
      { heading: '保存当前音效到云端', text: '登录后，选择自己的音效库或新建私人音效库，上传当前一条处理好的WAV。其他音效继续保留在工坊；保存失败时可重试或直接导出。' },
      { heading: '本机草稿与配方', text: '音效列表、素材、参数与导出勾选自动缓存到本机，不会自动上传。配方JSON只保存当前音效的参数，不含素材；请另行保留原音频。' },
      { heading: '三种导出与混音余量', text: '可导出当前WAV、所选独立WAV的ZIP，或按起始偏移叠成混音WAV。音高、声像、效果、音量、完整尾音与来源署名都会保留。检查混音可看实际峰值；超出余量时只统一降低整体音量，保留各条相对大小。' },
    ],
  },
  download: {
    title: '桌面客户端 · 使用方法',
    intro: '下载并安装 HitsoundBox Windows 桌面客户端，解锁本地谱面库与直接保存能力。',
    groups: ['下载与安装', '更新与同步'],
    sections: [
      { heading: '下载与安装', text: '点击主下载按钮获取最新 Windows 安装包；首次运行若系统提示未知发布者，点击「更多信息 → 仍要运行」即可。' },
      { heading: '自动更新', text: '开启自动检查后，客户端会在启动时和后台检查新版本。你也可以在左侧边栏底部头像菜单或设置页手动检查并一键升级，原有配置与登录状态都会保留。' },
    ],
  },
  changelog: {
    title: '更新日志 · 使用方法',
    intro: '查看从项目初期到现在的功能变化。',
    groups: ['查找与浏览', '时间与历史'],
    sections: [
      { heading: '搜索更新', text: '输入功能名或关键词，在全部历史中查找。可以同时选择新功能、体验改进或问题修复。' },
      { heading: '浏览历史', text: '按月份筛选；电脑上可以点左侧日期直接跳到当天。选择项目初期，可查看首批留存的功能。' },
      { heading: '加载更多', text: '默认先显示较新的内容，点击加载更早的更新继续阅读。搜索会查找全部记录，不受当前显示条数限制。' },
      { heading: '时间说明', text: '统一使用北京时间。有确切上线时刻时显示该时刻；只有留存时刻的标注记录时间；没有时刻就明确说明。' },
      { heading: '历史功能', text: '旧条目反映当时的功能，有些后来已移除或调整，具体以较新的记录为准。' },
    ],
  },
  admin: {
    title: '管理后台 · 使用方法',
    intro: '站点管理入口（仅管理员可见）。',
    groups: ['内容管理', '用户与系统'],
    sections: [
      { heading: '音效库管理', text: '审核转载库、处理违规音效库。' },
      { heading: '文件与内容', text: '点击文件名试听，按路径或库 ID 检索文件。仅超级管理员可修改官方覆盖文件，官方基础文件只读。举报和评论可在各自分页处理。' },
      { heading: '用户与系统', text: '管理账号状态、查看日志。超级管理员可在运维中心查看维护记录和抽检音频。' },
    ],
  },
  modqueue: {
    title: 'Mod Queue · 使用方法',
    intro: '管理自己的审图 / Hitsound 队列，或向其他玩家投稿谱面。',
    groups: ['浏览与投稿', '队列主管理'],
    sections: [
      { heading: '浏览与投稿', text: '支持按开启状态筛选与搜索队列；登录用户可投稿 osu! 谱面链接或 .osz 压缩包（≤50MB，不支持单独 .osu）。' },
      { heading: '隐私与展示', text: '队列主可自由开关是否在大厅展示（隐藏后直达链接仍可访问）以及是否公开排队列表；.osz 原文件仅队列主、投稿人及站务管理员可打开。' },
      { heading: '在编辑器打开', text: '队列主点击「在编辑器打开」后会自动标记为已读并移入「已阅」选项卡，同时支持留下备注与通知投稿人。' },
    ],
  },
  licenses: {
    title: '版权声明 · 使用方法',
    intro: '查看 HitsoundBox 原创开源许可、第三方依赖归属与全部原始授权文本。',
    groups: ['分类概览', '原文查阅'],
    sections: [
      { heading: '分类概览', text: '按框架依赖、移植代码、服务端解码与桌面组件、字体图标及音频采样分门别类查看适用许可与署名要求。' },
      { heading: '原文查阅', text: '下方「全部原始授权全文档案」完整收录仓库内全部许可证与来源声明原文，支持一键展开或复制纯文本。' },
    ],
  },
};

// eslint-disable-next-line react-refresh/only-export-components
export function buildHelpDialogData(view: View) {
  const helpView = view === 'editor' ? 'library' : view;
  const content = HELP_CONTENT[helpView];
  const split = helpView !== 'user' && content.sections.length > 3 ? 3 : 2;
  const sections: HelpDialogSection[] = content.groups.map((title, i) => ({
    id: i === 0 ? 'basics' : 'more',
    title,
    items: (i === 0 ? content.sections.slice(0, split) : content.sections.slice(split)).map((section) => ({
      term: section.heading,
      desc: section.text,
    })),
  }));
  return { helpView, title: content.title, intro: content.intro, sections };
}

export default function HelpButton() {
  const adaptDevice = useDeviceAdaptation();
  const view = useStore((s) => profileView(s.view, s.viewUserId, s.user?.osu_id ?? null));
  const osuId = useStore((s) => s.user?.osu_id ?? null);
  const [open, setOpen] = useState(false);
  const presence = usePresence(open ? view : null);
  const helpData = buildHelpDialogData(presence.value ?? view);
  const helpView = helpData.helpView;

  return (
    <>
      <button
        onClick={() => setOpen(true)}
        title="本页使用方法"
        aria-label="本页使用方法"
        className={adaptDevice ? "fixed bottom-5 right-5 z-40 flex h-10 w-10 items-center justify-center rounded-full bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] shadow-[0_4px_16px_rgba(255,102,171,0.45)] transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:scale-105 hover:bg-[#ff7fb6] active:scale-95" : "fixed bottom-5 right-5 z-80 flex h-10 w-10 items-center justify-center rounded-full bg-[#FF66AB] text-[var(--hsb-on-accent,#2a0f1f)] shadow-[0_4px_16px_rgba(255,102,171,0.45)] transition-[background-color,border-color,color,box-shadow,opacity,transform] hover:scale-105 hover:bg-[#ff7fb6] active:scale-95"}
      >
        <CircleHelp size={18} />
      </button>

      {presence.value !== null && (
        <HelpDialog
          key={helpView}
          title={helpData.title}
          intro={helpData.intro}
          sections={helpData.sections}
          presence={presence.state}
          onClose={() => setOpen(false)}
          onRestart={osuId !== null && isTutorialPage(helpView) ? () => {
            resetTutorial(osuId, helpView);
            window.dispatchEvent(new Event(TUTORIAL_RESTART_EVENT));
          } : undefined}
          restartLabel="重新看一遍本页教程"
        />
      )}
    </>
  );
}
