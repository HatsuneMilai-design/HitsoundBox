import { act, useState, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import Review from '@/components/events/EventBeatmapReviewModule';
import EventFormBuilder from '@/components/events/EventFormBuilder';
import { HsbDateTimePicker } from '@/components/ui/hsb-date-time-picker';
import { createBeatmapReviewTemplate } from '@/lib/eventFormSchema';

const dom = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module');
  const { JSDOM } = createRequire(new URL('../../web/package.json', import.meta.url))('jsdom');
  const { window } = new JSDOM('', { pretendToBeVisual: true, url: 'https://local.test' });
  for (const key of [
    'window',
    'document',
    'DocumentFragment',
    'HTMLElement',
    'HTMLFormElement',
    'Element',
    'Node',
    'Event',
    'KeyboardEvent',
    'getComputedStyle',
    'requestAnimationFrame',
    'cancelAnimationFrame',
  ]) {
    vi.stubGlobal(key, window[key]);
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  return window;
});

const storeState = vi.hoisted((): { user: { id: number } | null } => ({ user: { id: 1 } }));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/store', () => ({
  useStore: (select: (state: { user: { id: number } | null; setView: () => void }) => unknown) =>
    select({ user: storeState.user, setView: vi.fn() }),
}));
vi.mock('@/lib/beatmapPreview', () => ({ subscribeBeatmapPreview: () => vi.fn(), stopBeatmapPreview: vi.fn() }));
vi.mock('@/components/events/EventMarkdownEditor', () => ({ default: () => null }));
vi.mock('@/lib/eventPostsApi', () => ({
  EVENT_POST_OSZ_MAX_BYTES: 50 * 1024 * 1024,
  addEventReviewReviewerApi: vi.fn(),
  deleteEventSubmissionApi: vi.fn(),
  eventSubmissionOszUrl: vi.fn(() => ''),
  fetchEventReviewsPage: vi.fn(),
  removeEventReviewReviewerApi: vi.fn(),
  reviewEventSubmissionApi: vi.fn(),
  saveEventReviewConfigApi: vi.fn(),
  submitEventFormApi: vi.fn(),
  submitEventReviewLinkApi: vi.fn(),
  submitEventReviewOszApi: vi.fn(),
  updateEventReviewReviewerRoleApi: vi.fn(),
}));

let root: Root;

beforeEach(() => {
  storeState.user = { id: 1 };
  root = createRoot(document.body.appendChild(document.createElement('div')));
});

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.clearAllMocks();
});

afterAll(() => {
  dom.close();
  vi.unstubAllGlobals();
});

const baseConfig = {
  title: 'Event',
  description: '',
  qqGroup: '123',
  qqGroupNote: '',
  isOpen: true,
  maxPerUser: 1,
  deadlineAt: null as number | null,
  updatedAt: 1,
};

const renderReview = (
  configOverrides: Partial<ComponentProps<typeof Review>['data']['config']> = {},
  viewerOverrides: Partial<ComponentProps<typeof Review>['data']['viewer']> = {},
) =>
  act(async () => {
    const data = {
      config: { ...baseConfig, ...configOverrides },
      viewer: { canReview: false, myActiveCount: 0, ...viewerOverrides },
      submissions: [],
      reviewers: [],
      counts: {},
    } as unknown as ComponentProps<typeof Review>['data'];
    root.render(<Review postId="event" data={data} onRefresh={vi.fn()} />);
  });

const getActionButton = () => document.querySelector<HTMLButtonElement>('.ne-hero-actions button');

it.each([
  ['beatmap', createBeatmapReviewTemplate()],
  ['form', { version: 1 as const, enableReview: false, hasDeadline: true, hasLimit: true, blocks: [] }],
])('dims the logged-in %s submit button and shows 已过期 once deadline passes', async (_kind, formSchema) => {
  await renderReview({ deadlineAt: Date.now() - 1000, formSchema });
  const btn = getActionButton()!;
  expect(btn.disabled).toBe(true);
  expect(btn.classList.contains('mq-btn-expired')).toBe(true);
  expect(btn.classList.contains('mq-btn-primary')).toBe(false);
  expect(btn.textContent?.trim()).toBe('已过期');
  expect(btn.querySelector('.lucide-plus')).toBeNull();
  expect(btn.querySelector('.lucide-clock')).not.toBeNull();
});

it.each([
  ['beatmap', createBeatmapReviewTemplate(), '使用 osu! 登录投稿'],
  ['form', { version: 1 as const, enableReview: false, hasDeadline: true, hasLimit: true, blocks: [] }, '使用 osu! 登录填写'],
])('keeps the osu! login link unchanged for guests in %s mode after the deadline passes', async (_kind, formSchema, expected) => {
  storeState.user = null;
  await renderReview({ deadlineAt: Date.now() - 1000, formSchema });
  const link = document.querySelector<HTMLAnchorElement>('.ne-hero-actions a')!;
  expect(link.classList.contains('mq-btn-primary')).toBe(true);
  expect(link.textContent?.trim()).toBe(expected);
});

it('keeps primary styling when manually closed before the deadline', async () => {
  await renderReview({ isOpen: false, deadlineAt: Date.now() + 60_000 });
  const btn = getActionButton()!;
  expect(btn.disabled).toBe(true);
  expect(btn.classList.contains('mq-btn-primary')).toBe(true);
  expect(btn.textContent?.trim()).toBe('投稿谱面');
});

it('keeps primary styling when quota is reached before the deadline', async () => {
  await renderReview({ isOpen: true, maxPerUser: 1, deadlineAt: Date.now() + 60_000 }, { myActiveCount: 1 });
  const btn = getActionButton()!;
  expect(btn.disabled).toBe(true);
  expect(btn.classList.contains('mq-btn-primary')).toBe(true);
  expect(btn.textContent?.trim()).toBe('投稿谱面');
});

it('transitions the submit button to 已过期 automatically at the deadline', async () => {
  vi.useFakeTimers();
  const now = new Date('2027-01-01T12:00:00Z').getTime();
  vi.setSystemTime(now);
  await renderReview({ deadlineAt: now + 5000 });
  expect(getActionButton()!.textContent?.trim()).toBe('投稿谱面');
  await act(async () => {
    vi.advanceTimersByTime(5000);
  });
  const btn = getActionButton()!;
  expect(btn.disabled).toBe(true);
  expect(btn.classList.contains('mq-btn-expired')).toBe(true);
  expect(btn.textContent?.trim()).toBe('已过期');
});

it('opens a portaled rounded datetime picker, emits local values, clears, and intercepts Escape', async () => {
  const onChange = vi.fn();
  const parentEscape = vi.fn();
  const captureEscape = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !document.querySelector('[data-hsb-datetime-picker="open"]')) {
      parentEscape();
    }
  };
  window.addEventListener('keydown', captureEscape, true);

  function Wrapper() {
    const [val, setVal] = useState('2026-12-31T23:59');
    return (
      <HsbDateTimePicker
        value={val}
        ariaLabel="截止时间"
        onChange={(next) => {
          onChange(next);
          setVal(next);
        }}
      />
    );
  }

  try {
    await act(async () => root.render(<Wrapper />));
    expect(document.querySelector('input[type="datetime-local"]')).toBeNull();
    const trigger = document.querySelector<HTMLButtonElement>('button.hsb-dtp-trigger')!;
    expect(trigger.textContent?.trim()).toBe('2026/12/31 23:59');

    await act(async () => trigger.click());
    const popup = document.querySelector<HTMLDivElement>('[data-hsb-datetime-picker="open"]');
    expect(popup).not.toBeNull();
    expect(popup!.parentElement).toBe(document.body);

    const prevBtn = popup!.querySelector<HTMLButtonElement>('button[aria-label="上个月"]')!;
    await act(async () => prevBtn.click());
    expect(onChange).not.toHaveBeenCalled();

    const nextBtn = popup!.querySelector<HTMLButtonElement>('button[aria-label="下个月"]')!;
    await act(async () => nextBtn.click());
    expect(onChange).not.toHaveBeenCalled();

    const dayBtn = popup!.querySelector<HTMLButtonElement>('button[aria-label="2026-12-15"]')!;
    await act(async () => dayBtn.click());
    expect(onChange).toHaveBeenLastCalledWith('2026-12-15T23:59');

    const hourBtn = [...popup!.querySelectorAll<HTMLButtonElement>('[aria-label="选择小时"] button')].find(
      (b) => b.textContent === '08',
    )!;
    await act(async () => hourBtn.click());
    expect(onChange).toHaveBeenLastCalledWith('2026-12-15T08:59');

    const minuteBtn = [...popup!.querySelectorAll<HTMLButtonElement>('[aria-label="选择分钟"] button')].find(
      (b) => b.textContent === '30',
    )!;
    await act(async () => minuteBtn.click());
    expect(onChange).toHaveBeenLastCalledWith('2026-12-15T08:30');
    expect(trigger.textContent?.trim()).toBe('2026/12/15 08:30');

    await act(async () => {
      window.dispatchEvent(new dom.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.querySelector('[data-hsb-datetime-picker="open"]')).toBeNull();
    expect(parentEscape).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);

    await act(async () => trigger.click());
    expect(document.activeElement).toBe(document.querySelector('[data-hsb-datetime-picker="open"]'));
    await act(async () => {
      document.body.dispatchEvent(new dom.Event('pointerdown', { bubbles: true }));
    });
    expect(document.querySelector('[data-hsb-datetime-picker="open"]')).toBeNull();

    await act(async () => trigger.click());
    const reopened = document.querySelector<HTMLDivElement>('[data-hsb-datetime-picker="open"]')!;
    const clearBtn = [...reopened.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '清除')!;
    await act(async () => clearBtn.click());
    expect(onChange).toHaveBeenLastCalledWith('');
    expect(document.querySelector('[data-hsb-datetime-picker="open"]')).toBeNull();
  } finally {
    window.removeEventListener('keydown', captureEscape, true);
  }
});

it('closes the picker popup immediately when disabled becomes true while open', async () => {
  const onChange = vi.fn();
  await act(async () => root.render(<HsbDateTimePicker value="2026-12-31T23:59" onChange={onChange} />));
  const trigger = document.querySelector<HTMLButtonElement>('button.hsb-dtp-trigger')!;
  await act(async () => trigger.click());
  expect(document.querySelector('[data-hsb-datetime-picker="open"]')).not.toBeNull();
  await act(async () => root.render(<HsbDateTimePicker value="2026-12-31T23:59" disabled onChange={onChange} />));
  expect(document.querySelector('[data-hsb-datetime-picker="open"]')).toBeNull();
  expect(trigger.disabled).toBe(true);
});

it('renders HsbDateTimePicker inside EventFormBuilder when deadline is enabled', async () => {
  const schema = { ...createBeatmapReviewTemplate(), hasDeadline: true };
  await act(async () =>
    root.render(
      <EventFormBuilder
        mode="config-modal"
        enabled
        title="表单"
        onTitleChange={vi.fn()}
        description=""
        onDescriptionChange={vi.fn()}
        isOpen
        onIsOpenChange={vi.fn()}
        deadlineStr="2026-12-31T23:59"
        onDeadlineStrChange={vi.fn()}
        maxPerUser={1}
        onMaxPerUserChange={vi.fn()}
        schema={schema}
        onSchemaChange={vi.fn()}
      />,
    ),
  );
  expect(document.querySelector('input[type="datetime-local"]')).toBeNull();
  expect(document.querySelector('button.hsb-dtp-trigger')?.textContent?.trim()).toBe('2026/12/31 23:59');
});
