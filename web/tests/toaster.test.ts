import { describe, expect, it } from 'vitest';
import { Toaster } from '@/components/ui/sonner';

describe('状态提示的有效颜色与样式合并', () => {
  it('底色、文字与状态边框使用完整颜色，避免裸 HSL 通道被浏览器丢弃', () => {
    const props = Toaster({}).props;
    expect(props.style['--normal-bg']).toBe('#151322');
    expect(props.style['--normal-text']).toBe('#f4f4f9');
    expect(props.style['--success-border']).toBe('#34d399');
    expect(props.style['--warning-border']).toBe('#fbbf24');
    expect(props.style['--error-border']).toBe('#f87171');
    expect(props.richColors).toBe(true);
    expect(props.toastOptions.style.borderWidth).toBe(2);
  });

  it('编辑器定位样式与调用方选项不会覆盖基础颜色或提示卡片样式', () => {
    const props = Toaster({ style: { left: 308, top: 180 }, toastOptions: { duration: 8000 } }).props;
    expect(props.style.left).toBe(308);
    expect(props.style['--normal-bg']).toBe('#151322');
    expect(props.toastOptions.duration).toBe(8000);
    expect(props.toastOptions.style.borderWidth).toBe(2);
  });
});
