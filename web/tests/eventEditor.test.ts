import { isValidElement, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import EventMarkdownEditor from '../src/components/events/EventMarkdownEditor';

vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: (value: unknown) => [typeof value === 'function' ? value() : value, vi.fn()],
  useEffect: () => {},
  useCallback: (fn: unknown) => fn,
  useRef: (value: unknown) => ({ current: value }),
  useLayoutEffect: (effect: () => void) => effect(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => vi.unstubAllGlobals());

type Textarea = {
  ref: { current: { value: string; selectionStart: number; selectionEnd: number } };
  onPaste: (event: { clipboardData: { files: File[] }; preventDefault: () => void }) => void;
};
function findTextarea(node: ReactNode): Textarea | undefined {
  if (Array.isArray(node)) return node.map(findTextarea).find(Boolean);
  if (!isValidElement<Textarea & {children?: ReactNode}>(node)) return;
  return node.type === 'textarea' ? node.props : findTextarea(node.props.children);
}

it.each([50,500])('preserves text typed during image upload at a %i character limit', async maxLength => {
  let resolve!: (value: Response) => void;
  const response = new Promise<Response>(next => { resolve = next; });
  vi.stubGlobal('fetch', () => response);
  vi.stubGlobal('requestAnimationFrame', vi.fn());
  const onChange = vi.fn();
  const textarea = findTextarea(EventMarkdownEditor({ value: 'old', maxLength, onChange }))!;
  textarea.ref.current = { value: 'old', selectionStart: 3, selectionEnd: 3 };
  textarea.onPaste({ clipboardData: {files:[new File(['png'], 'a.png', {type:'image/png'})]}, preventDefault:vi.fn() });
  const latest = 'new words and a suffix';
  Object.assign(textarea.ref.current, {value: latest, selectionStart: 3, selectionEnd: 3});
  const url = '/api/events/media/00000000-0000-0000-0000-000000000001.png';
  resolve(Response.json({url}));
  await new Promise(resolve => setTimeout(resolve, 0));
  if (maxLength === 50) expect(onChange).not.toHaveBeenCalled();
  else expect(onChange).toHaveBeenCalledWith('new\n![a](' + url + ')\n words and a suffix');
});

it('submits the opened article token and keeps the independent review title', async () => {
  const {default: Modal} = await import('../src/components/events/EventPostEditorModal');
  const post = { id:'post', title:'Article', body:'body', editToken:'opened-token', featureType:'beatmap_review',
    category:'news',pinned:false, pinOrder:0, updatedAt:1,createdAt:1,publishedAt:1, author:{osuId:1,username:'a',avatar:''},
    canEdit:true,canDelete:true,coverImage:null,excerpt:'',commentCount:0,reviewSummary:null } as const;
  const config = {title:'Review title',description:'',qqGroup:'',qqGroupNote:'',isOpen:true,deadlineAt:null,maxPerUser:1,updatedAt:1};
  const fetch = vi.fn(async () => Response.json({post}));
  vi.stubGlobal('fetch',fetch);
  const modal = Modal({open:true,editingPost:post,editingReviewConfig:config,onSaved:vi.fn(),onClose:vi.fn()})!;
  function getSave(node: ReactNode): (() => void) | undefined {
    if (Array.isArray(node)) return node.map(getSave).find(Boolean);
    if (!isValidElement<{children?: ReactNode; onClick?: () => void; className?: string}>(node)) return;
    if (node.type === 'button' && node.props.className === 'mq-btn mq-btn-primary' &&
        Array.isArray(node.props.children) && node.props.children.includes('保存更改')) return node.props.onClick;
    return getSave(node.props.children);
  }
  const save = getSave(modal.type(modal.props));
  expect(save).toBeDefined();
  save!();
  expect(fetch).toHaveBeenCalledWith('/api/events/posts/post',expect.objectContaining({
    body:expect.stringContaining('"editToken":"opened-token"'),
  }));
  const args = vi.mocked(globalThis.fetch).mock.calls[0];
  const body = JSON.parse(String(args[1]?.body));
  expect(body).toMatchObject({title:'Article'});
  expect(body).not.toHaveProperty('reviewConfig');
});
