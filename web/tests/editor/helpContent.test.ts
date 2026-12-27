// 编辑器帮助内容（2026-10-08 重排：分节 + 左列操作 / 按键、右列一句话说明；
// 功能说明不再写在编辑区里，统一放帮助——用户定）。

import { describe, expect, it } from 'vitest';
import { EDITOR_HELP, splitCombo } from '@/editor/helpContent';

const allText = EDITOR_HELP.flatMap((s) => [s.title, s.intro ?? '', ...s.items.flatMap((i) => [i.term ?? '', ...(i.keys ?? []), i.desc])]).join('\n');
const section = (id: string) => EDITOR_HELP.find((s) => s.id === id)!;
const sectionText = (id: string) => {
  const s = section(id);
  return [s.title, s.intro ?? '', ...s.items.flatMap((i) => [i.term ?? '', ...(i.keys ?? []), i.desc])].join('\n');
};

describe('编辑器帮助内容', () => {
  it('Ctrl+S 只保存到本机，云端需要另按 Ctrl+Alt+S', () => {
    const files = EDITOR_HELP.find(section => section.id === 'files')!;
    const save = files.items.find(item => item.keys?.includes('Ctrl+S'))!;
    expect(save.desc).toContain('只保存到本机');
    expect(save.desc).toContain('Ctrl+Alt+S');
    expect(save.desc).not.toContain('同时存到云端');
  });
  it('皮肤音效开关说明入口、默认、回退顺序及本机偏好与谱面分离', () => {
    const item = section('panels').items.find(value => value.term === '使用皮肤音效');
    expect(item).toBeDefined();
    for (const text of ['默认开启', '自定义皮肤窗口', 'Hitsound 面板', '谱面指定的音效始终优先', '官方默认音效', '不改变皮肤外观或谱面', '撤销记录', '只记本机', '刷新后保留']) expect(item!.desc).toContain(text);
  });
  it('分节顺序', () => {
    expect(EDITOR_HELP.map((s) => s.id)).toEqual([
      'edit-modes',
      'transforms',
      'bookmarks',
      'live',
      'layout',
      'panels',
      'select',
      'timing',
      'quick-hitsound',
      'fullscreen',
      'wheel',
      'shortcuts',
      'files',
    ]);
  });

  it('选区变换帮助说明自由变换框并移除旧悬浮胶囊与 Ctrl+Shift+R/S', () => {
    const items = section('transforms').items;
    const box = items.find(i => i.term === '自由变换框')!.desc;
    for (const word of ['中性白细实线变换框', '8 个控制点', 'Alt', 'Shift', '5°', '一步撤销']) {
      expect(box).toContain(word);
    }
    expect(box).not.toContain('15°');
    expect(box).not.toContain('琥珀金');
    expect(sectionText('transforms')).not.toContain('Ctrl+Shift+R');
    expect(sectionText('transforms')).not.toContain('Ctrl+Shift+S');
    expect(sectionText('transforms')).not.toContain('悬浮胶囊');
  });

  it('90°旋转使用 Ctrl+<／Ctrl+>，说明逗号／句号键无需 Shift', () => {
    for (const combo of ['Ctrl+<', 'Ctrl+>']) {
      const item = section('transforms').items.find(i => i.keys?.includes(combo));
      expect(item?.desc).toContain('无需 Shift');
    }
    expect(sectionText('transforms')).toContain('逗号');
    expect(sectionText('transforms')).toContain('句号');
  });

  it('书签说明对齐 ppy 基础快捷键与底部全览条蓝线', () => {
    const text = sectionText('bookmarks');
    expect(text).toContain('Ctrl+B');
    expect(text).toContain('Ctrl+Shift+B');
    expect(text).toContain('底部整曲全览条');
  });

  it('每条：左列二选一（按键 / 文字），右列说明不为空；每节至少一条', () => {
    for (const s of EDITOR_HELP) {
      expect(s.items.length, s.id).toBeGreaterThan(0);
      for (const i of s.items) {
        expect(!!i.keys !== !!i.term, `${s.id}: ${i.desc}`).toBe(true);
        expect(i.desc.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('右键快速加音效：在「功能」菜单开启、预设怎么设、单击 / 框选、覆盖、滑条节点、可撤销', () => {
    const t = sectionText('quick-hitsound');
    for (const word of ['功能', 'Hitsound 面板', '右键单击', '按住右键框选', '选中该物件', '选中框内', '覆盖', '节点', 'Ctrl+Z']) expect(t).toContain(word);
  });

  it('右键功能开启时切换设置试听；再次单击和再次框选恢复原音效', () => {
    const s = section('quick-hitsound');
    expect(s.items.find(i => i.term === '设预设')?.desc).toContain('试听修改后的音效组合');
    expect(s.items.find(i => i.term === '右键单击物件')?.desc).toContain('再次右键恢复原来的音效');
    expect(s.items.find(i => i.term === '按住右键框选')?.desc).toContain('再次被框选的恢复原音效');
  });

  it('右键快速加音效：说明右键拖框会被浏览器鼠标手势抢走、怎么关（网页拦不住，用户定只写帮助）', () => {
    const t = sectionText('quick-hitsound');
    for (const word of ['鼠标手势', 'Edge', '设置', '阻止列表']) expect(t).toContain(word);
  });

  it('细分线下的 +（2026-10-09）：在节奏细分线上快速加红线 / 绿线', () => {
    const t = sectionText('timing');
    for (const word of ['细分线', '+', '红线', '绿线', '−', '删']) expect(t).toContain(word);
  });

  it('绿线区域标记：跳过红线、取消中间绿线会断开、批改可撤销、全部取消、不保存', () => {
    const t = sectionText('timing');
    for (const word of ['仅绿线可标记', '起点', '终点', '跳过中间的红线', '粉色', '断开', '已标记的绿线', 'Ctrl+Z', '全部取消', '刷新']) expect(t).toContain(word);
  });

  it('全屏：屏蔽浏览器快捷键、按住 Esc 退出、浏览器限制', () => {
    const t = sectionText('fullscreen');
    for (const word of ['屏蔽', 'Esc', 'Firefox']) expect(t).toContain(word);
  });

  it('文件保存与恢复：显式保存才写云端，最后打开的谱面和未保存修改可仅留本机', () => {
    const t = sectionText('files');
    for (const word of ['Ctrl+S', '本机', '云端', '历史记录', '20', '离开', '最后打开', '仍标为未保存', '放弃并加载']) expect(t).toContain(word);
  });

  it('时间轴框选帮助说明指针不动仍更新、松手前实时选中及外缘接触判据', () => {
    const text = sectionText('select');
    for (const word of ['按下时的谱面时间', '指针不动', '松手前', '外缘', '接触', 'Ctrl', '松手才应用音效']) expect(text).toContain(word);
  });

  it('帮助里不再出现「工程」字样（2026-10-08 用户定：工程 → 文件）', () => {
    expect(allText).not.toContain('工程');
  });

  it('物件轨拖动时间说明细分、多选、滑条尾优先与取消及专注限制', () => {
    const description = section('edit-modes').items.find(i => i.term === '物件轨拖动时间')!.desc;
    for (const word of ['节奏细分', '整组平移', '时长不变', '折返', '同刻物件保留', '一步撤销', '失焦', '音效专注']) expect(description).toContain(word);
  });

  it('物件重叠吸附说明可见目标、整组平移、未堆叠坐标及时间／音效不变', () => {
    const description = section('edit-modes').items.find(i => i.term === '物件重叠吸附')!.desc;
    for (const text of ['当前可见', '圆心', '滑条路径端点', '可见折点', '多选整组平移', '未堆叠坐标', '不改变时间或音效', '一步撤销', '原拍长规则']) {
      expect(description).toContain(text);
    }
  });

  it('模式帮助明确右键收尾、音效、删除的优先级及音效专注限制', () => {
    expect(sectionText('edit-modes')).toContain('不能增加、删除、移动或改变物件路径');
    expect(sectionText('edit-modes')).toContain('音效专注模式下，右键快速加音效开启则覆盖／恢复音效');
    expect(sectionText('edit-modes')).toContain('物件编辑模式下该功能已禁用并隐藏，可右键删除锚点或物件');
    expect(section('select').items.some((i) => i.keys?.includes('Delete'))).toBe(true);
  });
});

describe('splitCombo：按键组合拆成键帽', () => {
  it('按 + 拆分', () => {
    expect(splitCombo('Ctrl+Shift+←')).toEqual(['Ctrl', 'Shift', '←']);
    expect(splitCombo('Alt+滚轮')).toEqual(['Alt', '滚轮']);
    expect(splitCombo('?')).toEqual(['?']);
  });
});
