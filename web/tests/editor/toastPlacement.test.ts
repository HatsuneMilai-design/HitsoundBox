import { describe, expect, it } from 'vitest';
import { fitEditorToast } from '@/editor/toastPlacement';

describe('编辑器提示锚点', () => {
  it('空间充足时跟随选择按钮右侧、时间轴下方的锚点', () => {
    expect(fitEditorToast({ left: 308, top: 180 }, { width: 1280, height: 720 })).toEqual({ left: 308, top: 180, width: 360 });
    expect(fitEditorToast({ left: 380, top: 248 }, { width: 1280, height: 720 })).toEqual({ left: 380, top: 248, width: 360 });
  });

  it('窄屏与侧栏挤压时仍完整留在视口内', () => {
    const result = fitEditorToast({ left: 480, top: 180 }, { width: 280, height: 420 });
    expect(result).toEqual({ left: 8, top: 180, width: 264 });
    expect(result.left + result.width).toBeLessThanOrEqual(272);
  });

  it('时间轴过高或窗口过小时夹紧提示起点', () => {
    expect(fitEditorToast({ left: -20, top: 700 }, { width: 900, height: 600 })).toEqual({ left: 8, top: 520, width: 360 });
  });
});
