// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import LibraryPage from '@/pages/LibraryPage';

it('站点存储被禁用时，音效库和顶栏仍能渲染并读取设置弹窗的下载源偏好', () => {
  const denied = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('blocked', 'SecurityError');
  });
  try {
    expect(renderToString(createElement(LibraryPage))).toContain('site-topbar');
    expect(denied).toHaveBeenCalled();
  } finally {
    denied.mockRestore();
  }
});
