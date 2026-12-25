import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MascotSprite } from '@/components/mascot/MascotSprite';
import {
  MASCOT_NAME_ORIGIN_CHANCE,
  MASCOT_NAME_ORIGIN_EASTER_EGG,
  pickRandomMascotLine,
  pickSoundBanter,
  pickVisitGreeting,
  resolveMascotFrame,
} from '@/components/mascot/mascotLines';
import { classifyMascotHref, extractMascotTimestamps, parseMascotSegments } from '@/components/mascot/mascotLinks';
import { paginateMascotReply, sanitizeMascotDisplayText } from '@/components/mascot/mascotPagination';
import {
  clampMascotPosition,
  clampMenuPosition,
  computeBubblePlacement,
  computeInputBarPlacement,
  computeSettingsPanelPlacement,
  defaultMascotPosition,
  computeDrawerPlacement,
} from '@/components/mascot/mascotPosition';
import {
  appendTranscriptEntry,
  computeDragSwayDeg,
  findDirectConfirmableProposalEntry,
  getMascotQuickChips,
  isDirectConfirmEditCommand,
  MAX_MASCOT_TRANSCRIPT_ITEMS,
  nextPokeReaction,
  pickDragDropLine,
} from '@/components/mascot/mascotInteraction';
import {
  DEFAULT_MASCOT_SETTINGS,
  loadMascotCollapsed,
  loadMascotSettings,
  resolveEffectiveScale,
  resolveSpriteSize,
  saveMascotSettings,
  setMascotEnabled,
} from '@/components/mascot/mascotSettings';
import {
  publishEditorMascotState,
  readLiveEditorMascotState,
  registerEditorMascotControls,
} from '@/lib/mascotEditorBridge';

describe('看板娘「十云」前端逻辑与八帧无残影立绘', () => {
  it('链接白名单放行站内安全路由（含 /download）和 osu.ppy.sh', () => {
    expect(classifyMascotHref('/workshop')).toEqual({ href: '/workshop', external: false });
    expect(classifyMascotHref('/download')).toEqual({ href: '/download', external: false });
    expect(classifyMascotHref('/user/7562902')).toEqual({ href: '/user/7562902', external: false });
    expect(classifyMascotHref('/?q=kick%20hard')).toEqual({ href: '/?q=kick%20hard', external: false });
    expect(classifyMascotHref('https://osu.ppy.sh/users/7562902')).toEqual({
      href: 'https://osu.ppy.sh/users/7562902',
      external: true,
    });

    expect(classifyMascotHref('javascript:alert(1)')).toBeNull();
    expect(classifyMascotHref('//evil.example/user/1')).toBeNull();
    expect(classifyMascotHref('https://evil.example/users/1')).toBeNull();
    expect(classifyMascotHref('/unknown-page')).toBeNull();

    const segments = parseMascotSegments(
      '去看看 [mrekk](/user/7562902) 或 [官网](https://osu.ppy.sh/users/2) 还有 [坏链](https://bad.site/x)',
    );
    expect(segments).toEqual([
      { type: 'text', text: '去看看 ' },
      { type: 'link', label: 'mrekk', href: '/user/7562902', external: false },
      { type: 'text', text: ' 或 ' },
      { type: 'link', label: '官网', href: 'https://osu.ppy.sh/users/2', external: true },
      { type: 'text', text: ' 还有 ' },
      { type: 'text', text: '坏链' },
    ]);

    expect(extractMascotTimestamps('去 00:29:510、01:02:345、重复 00:29:510 和非法 00:99:000')).toEqual([
      { label: '00:29:510', timeMs: 29510 },
      { label: '01:02:345', timeMs: 62345 },
    ]);

    expect(
      parseMascotSegments('看看 00:29:510 和 [编辑页](/editor)', { enableTimestamps: true }),
    ).toEqual([
      { type: 'text', text: '看看 ' },
      { type: 'timestamp', label: '00:29:510', timeMs: 29510 },
      { type: 'text', text: ' 和 ' },
      { type: 'link', label: '编辑页', href: '/editor', external: false },
    ]);
  });

  it('左键随机台词不会连续重复同一句', () => {
    const first = pickRandomMascotLine('library', null, () => 0);
    const second = pickRandomMascotLine('library', first.text, () => 0);
    expect(second.text).not.toBe(first.text);
  });

  it('拖动坐标、气泡/纯输入框/设置面板/右键菜单定位均严格限制在视口内', () => {
    const vp = { width: 1280, height: 800 };
    const size = { width: 132, height: 134 };

    expect(defaultMascotPosition(vp, size)).toEqual({ x: 1132, y: 656 });
    expect(clampMascotPosition({ x: -120, y: 9999 }, vp, size)).toEqual({ x: 8, y: 658 });
    expect(clampMascotPosition({ x: 9999, y: -50 }, vp, size)).toEqual({ x: 1140, y: 8 });

    const topBubble = computeBubblePlacement({ x: 10, y: 20 }, size, vp, 256);
    expect(topBubble.place).toBe('bottom');
    expect(topBubble.left).toBe(12);
    expect(topBubble.top).toBe(162);

    const rightSideBar = computeInputBarPlacement({ x: 1100, y: 600 }, size, vp);
    expect(rightSideBar).toEqual({ left: 802, top: 678, side: 'left' });
    const leftEdgeBar = computeInputBarPlacement({ x: 20, y: 30 }, size, vp);
    expect(leftEdgeBar).toEqual({ left: 162, top: 108, side: 'right' });

    const settingsPos = computeSettingsPanelPlacement({ x: 1100, y: 600 }, size, vp);
    expect(settingsPos.left).toBe(812);
    expect(settingsPos.top).toBe(438);

    expect(clampMenuPosition({ x: 1260, y: 780 }, { width: 192, height: 196 }, vp)).toEqual({
      x: 1078,
      y: 594,
    });
  });

  it.each([
    [false, 'normal', false, false, 'lifted-idle'],
    [false, 'normal', false, true, 'lifted-side'],
    [true, 'normal', true, false, 'lifted-talk'],
    [true, 'happy', false, true, 'lifted-talk'],
    [true, 'shy', false, false, 'lifted-side'],
    [false, 'speechless', true, false, 'lifted-side'],
  ] as const)('拎起时按说话、余留表情和侧瞥选择帧：%s / %s / %s / %s', (speaking, mood, holdExpression, liftedGlance, frame) => {
    expect(resolveMascotFrame({
      speaking, mood, holdExpression, liftedGlance, dragging: true, blinking: false, loading: false,
    })).toBe(frame);
  });

  it('拖拽摆动随速度和方向变化，平滑回正且钳位在 12 度内', () => {
    expect(computeDragSwayDeg(8, 16, 0)).toBe(2.06);
    expect(computeDragSwayDeg(-8, 16, 0)).toBe(-2.06);
    expect(computeDragSwayDeg(0, 16, 10)).toBe(4.5);
    expect(computeDragSwayDeg(100, 1, 20)).toBe(12);
    expect(computeDragSwayDeg(-100, 1, -20)).toBe(-12);
    expect(computeDragSwayDeg(8, 0, 0)).toBe(4.13);
    expect(computeDragSwayDeg(Infinity, NaN, -Infinity)).toBe(0);
  });

  it('只把独立确认指令当作应用提案', () => {
    for (const text of ['确认', ' 确认应用！ ', '确认修改。', 'OK!', 'Apply']) {
      expect(isDirectConfirmEditCommand(text)).toBe(true);
    }
    for (const text of ['', '确认？', '确认一下长度', '不确认', '可以先预览吗', 'confirm when ready']) {
      expect(isDirectConfirmEditCommand(text)).toBe(false);
    }

    const proposal = { id: 'p1', title: '修绿线', summary: ['a'], operations: [] };
    const pendingEntry = {
      id: 2,
      role: 'assistant' as const,
      text: '好了',
      createdAt: 2,
      editProposal: proposal,
      editPreview: {
        canApply: true,
        requiresObjectEditing: false,
        affectedDifficulties: [],
        affectedObjectCount: 0,
        warnings: [],
        focusTimeMs: null,
      },
      editStatus: 'pending' as const,
    };
    expect(findDirectConfirmableProposalEntry([pendingEntry], 'editor')).toBe(pendingEntry);
    expect(findDirectConfirmableProposalEntry([pendingEntry], 'library')).toBeNull();
    expect(
      findDirectConfirmableProposalEntry(
        [pendingEntry, { id: 3, role: 'user', text: '聊点别的', createdAt: 3 }, { id: 4, role: 'assistant', text: '好呀', createdAt: 4 }],
        'editor',
      ),
    ).toBeNull();
  });

  it('编辑器快捷芯片包含图集工具与自检入口', () => {
    expect(getMascotQuickChips('editor', 'web').some((c) => c.kind === 'open-mapset-tools')).toBe(true);
    expect(getMascotQuickChips('beatmaps', 'web')[0]).toMatchObject({ kind: 'desktop-action', desktopAction: 'open-beatmaps' });
  });

  it('八帧立绘严格只有一帧可见，每句话只切一次稳定表情不来回跳动', () => {
    expect(
      resolveMascotFrame({ speaking: false, mood: 'normal', blinking: false, loading: false, holdExpression: false }),
    ).toBe('closed');
    expect(
      resolveMascotFrame({ speaking: false, mood: 'normal', blinking: true, loading: false, holdExpression: false }),
    ).toBe('blink');
    expect(
      resolveMascotFrame({ speaking: false, mood: 'normal', blinking: false, loading: true, holdExpression: false }),
    ).toBe('blink');
    expect(
      resolveMascotFrame({ speaking: true, mood: 'normal', blinking: false, loading: false, holdExpression: true }),
    ).toBe('talk');
    expect(
      resolveMascotFrame({ speaking: false, mood: 'normal', blinking: false, loading: false, holdExpression: true }),
    ).toBe('closed');
    expect(
      resolveMascotFrame({ speaking: true, mood: 'shy', blinking: false, loading: false, holdExpression: true }),
    ).toBe('side');
    expect(
      resolveMascotFrame({ speaking: true, mood: 'speechless', blinking: false, loading: false, holdExpression: true }),
    ).toBe('side');
    expect(
      resolveMascotFrame({ speaking: false, mood: 'speechless', blinking: false, loading: false, holdExpression: true }),
    ).toBe('side');
    expect(
      resolveMascotFrame({ speaking: true, mood: 'happy', blinking: false, loading: false, holdExpression: true }),
    ).toBe('happy');
    expect(
      resolveMascotFrame({ speaking: false, mood: 'happy', blinking: false, loading: false, holdExpression: true }),
    ).toBe('happy');

    const closedHtml = renderToStaticMarkup(
      createElement(MascotSprite, { speaking: false, mood: 'normal' }),
    );
    expect(closedHtml).toContain('data-active-frame="closed"');
    expect((closedHtml.match(/visibility:visible/g) ?? []).length).toBe(1);
    expect((closedHtml.match(/visibility:hidden/g) ?? []).length).toBe(8);
    expect(closedHtml).toContain('draggable="false"');
    expect(closedHtml).not.toContain('hsb-mascot-sweat-drop is-visible');

    const speechlessHtml = renderToStaticMarkup(
      createElement(MascotSprite, {
        speaking: false,
        mood: 'speechless',
        holdExpression: true,
        showSweat: true,
      }),
    );
    expect(speechlessHtml).toContain('data-active-frame="side"');
    expect(speechlessHtml).toContain('hsb-mascot-sweat-drop is-visible');

    const shyHtml = renderToStaticMarkup(
      createElement(MascotSprite, {
        speaking: true,
        mood: 'shy',
        holdExpression: true,
      }),
    );
    expect(shyHtml).toContain('data-active-frame="side"');
    expect(shyHtml).not.toContain('hsb-mascot-blush');
    expect(shyHtml).not.toContain('is-mood-shy');

    const blinkHtml = renderToStaticMarkup(
      createElement(MascotSprite, {
        speaking: false,
        mood: 'normal',
        blinking: true,
      }),
    );
    expect(blinkHtml).toContain('data-active-frame="blink"');
    expect((blinkHtml.match(/visibility:visible/g) ?? []).length).toBe(1);
    expect((blinkHtml.match(/visibility:hidden/g) ?? []).length).toBe(8);

    const liftedBlinkHtml = renderToStaticMarkup(
      createElement(MascotSprite, {
        speaking: false,
        mood: 'normal',
        blinking: true,
        dragging: true,
      }),
    );
    expect(liftedBlinkHtml).toContain('data-active-frame="lifted-blink"');
    expect((liftedBlinkHtml.match(/visibility:visible/g) ?? []).length).toBe(1);
    expect((liftedBlinkHtml.match(/visibility:hidden/g) ?? []).length).toBe(8);
    expect(
      resolveMascotFrame({
        speaking: false,
        mood: 'normal',
        blinking: false,
        loading: true,
        holdExpression: false,
        dragging: true,
      }),
    ).toBe('lifted-blink');
  });

  it('登录时间间隔问候、音效吐槽和大小缩放配置行为准确', () => {
    const now = Date.UTC(2026, 10, 29, 14, 0, 0);
    const thirtyFiveDaysAgo = new Date(now - 35 * 86_400_000).toISOString().slice(0, 19).replace('T', ' ');
    const longAbsent = pickVisitGreeting({
      username: 'Lasse',
      previousSeenAt: thirtyFiveDaysAgo,
      nowMs: now,
      localHour: 14,
      isGuest: false,
    });
    expect(longAbsent?.mood).toBe('shy');
    expect(longAbsent?.absenceDays).toBe(35);
    expect(longAbsent?.text).toContain('Lasse');

    const twoHoursAgo = new Date(now - 2 * 3600_000).toISOString().slice(0, 19).replace('T', ' ');
    expect(
      pickVisitGreeting({
        username: 'Lasse',
        previousSeenAt: twoHoursAgo,
        nowMs: now,
        localHour: 14,
        isGuest: false,
      }),
    ).toBeNull();
    const lateNight = pickVisitGreeting({
      username: 'Lasse',
      previousSeenAt: twoHoursAgo,
      nowMs: now,
      localHour: 2,
      isGuest: false,
    });
    expect(lateNight?.sweat).toBe(true);

    const kickBanter = pickSoundBanter({ name: 'soft-kick-heavy.wav', action: 'audition' }, () => 0);
    expect(kickBanter.text).toBeTruthy();

    expect(resolveEffectiveScale(DEFAULT_MASCOT_SETTINGS, false)).toBe(1);
    expect(resolveEffectiveScale(DEFAULT_MASCOT_SETTINGS, true)).toBe(0.72);
    expect(resolveEffectiveScale({ ...DEFAULT_MASCOT_SETTINGS, scale: 2.5 }, true)).toBe(1.5);
    expect(loadMascotCollapsed(390)).toBe(true);
    expect(loadMascotCollapsed(1280)).toBe(false);
    expect(resolveSpriteSize(0.5)).toEqual({ width: 119, height: 121 });
    expect(resolveSpriteSize(1)).toEqual({ width: 198, height: 202 });
  });

  it('低概率触发名字由来两段式彩蛋且不连续重复触发', () => {
    expect(MASCOT_NAME_ORIGIN_CHANCE).toBe(0.03);

    const hit = pickRandomMascotLine('library', null, () => 0.01);
    expect(hit).toEqual(MASCOT_NAME_ORIGIN_EASTER_EGG);
    expect(hit.text).toBe('我曾经的名字叫【去】，也是现在十云这个名字的由来。');
    expect(hit.mood).toBe('normal');
    expect(hit.sweat).toBeUndefined();
    expect(hit.followUp).toEqual({
      text: '......我也不知道给我起名的人咋想的。',
      mood: 'speechless',
      sweat: true,
    });

    const miss = pickRandomMascotLine('library', null, () => 0.5);
    expect(miss.text).not.toBe(MASCOT_NAME_ORIGIN_EASTER_EGG.text);
    expect(miss.followUp).toBeUndefined();

    const blockedAfterFirst = pickRandomMascotLine('library', hit.text, () => 0);
    expect(blockedAfterFirst.text).not.toBe(MASCOT_NAME_ORIGIN_EASTER_EGG.text);

    const blockedAfterSecond = pickRandomMascotLine('library', hit.followUp!.text, () => 0);
    expect(blockedAfterSecond.text).not.toBe(MASCOT_NAME_ORIGIN_EASTER_EGG.text);
  });

  it('setMascotEnabled 开关看板娘时持久化且保留原有缩放与提醒配置', () => {
    const storeMap = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => { storeMap.set(k, v); },
        removeItem: (k: string) => { storeMap.delete(k); },
      },
    };
    try {
      saveMascotSettings({
        ...DEFAULT_MASCOT_SETTINGS,
        scale: 1.25,
        greetOnVisit: false,
        chatterLevel: 'quiet',
      });
      const disabled = setMascotEnabled(false);
      expect(disabled.enabled).toBe(false);
      expect(disabled.scale).toBe(1.25);
      expect(disabled.greetOnVisit).toBe(false);
      expect(loadMascotSettings().enabled).toBe(false);

      const reenabled = setMascotEnabled(true);
      expect(reenabled.enabled).toBe(true);
      expect(reenabled.scale).toBe(1.25);
      expect(reenabled.chatterLevel).toBe('quiet');
    } finally {
      delete (globalThis as { window?: unknown }).window;
    }
  });

  it('readLiveEditorMascotState 在切换难度后即时读取当前难度而非滞留旧状态', () => {
    publishEditorMascotState({
      active: true,
      beatmapKey: 'p1::diffA',
      difficultyId: 'diffA',
      difficultyVersion: 'Insane',
      issues: [],
    });
    registerEditorMascotControls({
      seekToTime: () => {},
      openHelp: () => {},
      openAddSample: () => {},
      getLiveState: () => ({
        active: true,
        beatmapKey: 'p1::diffB',
        difficultyId: 'diffB',
        difficultyVersion: 'Extra',
        issues: [
          {
            kind: 'offscreen-objects',
            signature: 'offscreen-objects:1',
            count: 1,
            firstTimeMs: 61498,
            summary: '有一处物件超出 4:3 可视区域',
          },
        ],
      }),
    });
    try {
      const live = readLiveEditorMascotState();
      expect(live.difficultyId).toBe('diffB');
      expect(live.difficultyVersion).toBe('Extra');
      expect(live.issues).toHaveLength(1);
    } finally {
      registerEditorMascotControls(null);
      publishEditorMascotState({
        active: false,
        beatmapKey: '',
        difficultyId: '',
        difficultyVersion: '',
        issues: [],
      });
    }
  });

  it('sanitizeMascotDisplayText 清理残留 AI 排版符号但保留链接、文件名下划线、省略号与时间戳', () => {
    const cleaned = sanitizeMascotDisplayText(
      '### 审查结果\n- **主音频** `soft_kick.wav` 码率偏高——去 [编辑页](/editor) 看下 00:29:510……',
    );
    expect(cleaned).toBe(
      '审查结果\n主音频 soft_kick.wav 码率偏高 去 [编辑页](/editor) 看下 00:29:510……',
    );
  });

  it('paginateMascotReply 对短回复保持单页、对多段审图按页拆分且绝不切断链接或时间戳', () => {
    expect(paginateMascotReply('嗯')).toEqual(['嗯']);

    const review = [
      '刚扫了一遍 这图有几个地方得动一下',
      '最低难度卡死在 Hard 了 最长 Drain 才 2分39秒 没到 3分30秒 按规矩必须补一张 Normal 或更低',
      '滑条那俩音 soft-slidertick.wav 和 soft-sliderslide.wav 都是 44B 空文件 会踩 RC 红线',
      'AudioLeadIn 现在是 0 首物件在 00:00:000 前面没缓冲 补到 2000 以上就行',
    ].join('\n\n');
    const reviewPages = paginateMascotReply(review);
    expect(reviewPages).toHaveLength(3);
    expect(reviewPages[0]).toContain('刚扫了一遍');
    expect(reviewPages[0]).toContain('最低难度卡死在 Hard 了');
    expect(reviewPages[1]).toContain('soft-slidertick.wav');
    expect(reviewPages[2]).toContain('00:00:000');

    const longSingle =
      '这里有好几个地方都要顺手处理一下 先去 [编辑页](/editor) 选好目录 再回到 01:23:456 检查这里的物件分布情况 确保不会和前面几组重复或者超出可视范围';
    const splitPages = paginateMascotReply(longSingle, { maxCharsPerPage: 48 });
    expect(splitPages.length).toBeGreaterThanOrEqual(2);
    expect(splitPages.some((p) => p.includes('[编辑页](/editor)'))).toBe(true);
    expect(splitPages.some((p) => p.includes('01:23:456'))).toBe(true);
    for (const page of splitPages) {
      expect(page).not.toMatch(/\[[^\]]*$/);
    }
  });

  it('paginateMascotReply 在 emoji 代理对边界拆分时不产生孤立代理字符', () => {
    const emojiText = '🎵✨🔥'.repeat(30);
    const pages = paginateMascotReply(emojiText, { maxCharsPerPage: 15 });
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      for (let i = 0; i < page.length; i++) {
        const code = page.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = page.charCodeAt(i + 1);
          expect(next).toBeGreaterThanOrEqual(0xdc00);
          expect(next).toBeLessThanOrEqual(0xdfff);
          i++;
        } else if (code >= 0xdc00 && code <= 0xdfff) {
          throw new Error('Found lone low surrogate in paginated output');
        }
      }
    }
  });

  it('mascotInteraction: 连击戳一戳分层、拖拽落地彩蛋、场景快捷芯片与对话记录上限', () => {
    expect(nextPokeReaction([], 1000, () => 0).tier).toBe('normal');
    expect(nextPokeReaction([1000, 1500], 2000, () => 0).tier).toBe('shy');
    expect(nextPokeReaction([1000, 1200, 1400, 1600, 1800], 2000, () => 0).tier).toBe('annoyed');
    expect(nextPokeReaction([1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700], 1800, () => 0).tier).toBe('dodge');

    expect(pickDragDropLine(() => 0.1)).not.toBeNull();
    expect(pickDragDropLine(() => 0.99)).toBeNull();

    expect(getMascotQuickChips('editor', 'web').length).toBeGreaterThanOrEqual(3);
    expect(getMascotQuickChips('library', 'web').length).toBeGreaterThanOrEqual(2);
    expect(getMascotQuickChips('beatmaps', 'web').length).toBeGreaterThanOrEqual(2);

    let list = appendTranscriptEntry([], {
      id: 1,
      role: 'user',
      text: '消息1',
      createdAt: 1,
    });
    for (let i = 2; i <= MAX_MASCOT_TRANSCRIPT_ITEMS + 3; i++) {
      list = appendTranscriptEntry(list, {
        id: i,
        role: 'user',
        text: `消息${i}`,
        createdAt: i,
      });
    }
    expect(list).toHaveLength(MAX_MASCOT_TRANSCRIPT_ITEMS);
    expect(list[0].id).toBe(4);
  });

  it('mascotPosition: 窄屏下气泡尺寸夹紧且抽屉避开看板娘', () => {
    const narrowVp = { width: 320, height: 500 };
    const pos = { x: 100, y: 280 };
    const size = { width: 120, height: 120 };
    const bubble = computeBubblePlacement(pos, size, narrowVp);
    expect(bubble.width).toBeLessThanOrEqual(300);
    expect(bubble.maxHeight).toBeGreaterThanOrEqual(160);

    const drawer = computeDrawerPlacement(pos, size, { width: 1280, height: 800 });
    expect(drawer.left).toBeGreaterThanOrEqual(12);
    expect(drawer.top).toBeGreaterThanOrEqual(12);
    expect(drawer.left + drawer.width).toBeLessThanOrEqual(1280);
    expect(drawer.top + drawer.height).toBeLessThanOrEqual(800);
  });
});
