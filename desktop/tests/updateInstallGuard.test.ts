import React, { Children, createElement, isValidElement, useState, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DesktopShell } from '@/desktop/DesktopShell';
import { UpdateModal } from '@/desktop/UpdateModal';
import { useDesktopStore } from '@/desktop/desktopStore';
import * as updater from '@/desktop/updater';
import * as bridge from '@/lib/desktopBridge';

type Flush = (mode: 'auto' | 'save' | 'discard') => Promise<boolean>;

vi.mock('react', async original => {
  const react = await original<typeof import('react')>();
  return { ...react, useState: vi.fn(react.useState) };
});

beforeEach(() => {
  vi.spyOn(React, 'useSyncExternalStore').mockImplementation((_, getSnapshot) => getSnapshot());
  useDesktopStore.getState().setEditorDirty(false);
  updater.useUpdaterStore.getState().reset();
});

afterEach(() => {
  vi.restoreAllMocks();
  updater.setUpdaterDepsForTests(null);
});

function mountShell() {
  const editor = vi.fn<(save: boolean) => Promise<boolean>>().mockResolvedValue(true);
  vi.spyOn(bridge, 'createEditorFlushRequests').mockReturnValue({ request: editor, acknowledge: vi.fn() });
  let flush!: Flush;
  function Probe() {
    const shell = DesktopShell({ shownView: 'library', shownUserId: null });
    Children.forEach(shell.props.children, (node) => {
      if (isValidElement<{ onFlushBeforeInstall: Flush }>(node) && node.type === UpdateModal) {
        flush = node.props.onFlushBeforeInstall;
      }
    });
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return { flush, editor };
}

it('allows automatic installation only for an unchanged clean editor', async () => {
  const { flush, editor } = mountShell();
  useDesktopStore.getState().setEditorDirty(true);
  expect(await flush('auto')).toBe(false);
  expect(editor).not.toHaveBeenCalled();
  useDesktopStore.getState().setEditorDirty(false);
  expect(await flush('auto')).toBe(true);
  expect(editor).not.toHaveBeenCalled();
});

it.each(['save', 'discard'] as const)('sends explicit %s to editor flush when dirty', async mode => {
  const { flush, editor } = mountShell();
  useDesktopStore.getState().setEditorDirty(true);
  editor.mockResolvedValueOnce(false);
  expect(await flush(mode)).toBe(false);
  expect(editor).toHaveBeenCalledExactlyOnceWith(mode === 'save');
  expect(useDesktopStore.getState().editorDirty).toBe(true);
  expect(await flush(mode)).toBe(true);
  expect(editor).toHaveBeenLastCalledWith(mode === 'save');
});

function findClick(tree: ReactNode, label: string): (() => void) | undefined {
  for (const child of Children.toArray(tree)) {
    if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(child)) continue;
    if (child.type === 'button' && Children.toArray(child.props.children).includes(label)) return child.props.onClick;
    const click = findClick(child.props.children, label);
    if (click) return click;
  }
}

it.each(['save', 'discard'] as const)('reopens the dirty prompt after a failed auto check and waits for %s', async mode => {
  const { editor, flush } = mountShell();
  const onFlushBeforeInstall = vi.fn(async (reqMode: 'auto' | 'save' | 'discard') => {
    if (reqMode === 'auto') {
      useDesktopStore.getState().setEditorDirty(true);
      return true;
    }
    return flush(reqMode);
  });
  useDesktopStore.getState().setEditorDirty(false);
  const install = vi.fn();
  const check = vi.fn().mockResolvedValue({ version: '1.1.0', download: vi.fn(), install });
  updater.setUpdaterDepsForTests({ isTauri: () => true, check, checkFrontendOta: async () => null, relaunch: vi.fn() });
  await updater.checkForAppUpdate();
  const flow = vi.spyOn(updater, 'downloadAndInstallUpdate');
  let prompt = false;
  async function clickButton(label: string) {
    vi.mocked(useState).mockImplementationOnce(() => [prompt, next => { prompt = Boolean(next); }]);
    let click: (() => void) | undefined;
    function Probe() {
      click = findClick(UpdateModal({ onFlushBeforeInstall }), label);
      return null;
    }
    renderToStaticMarkup(createElement(Probe));
    expect(click).toBeTypeOf('function');
    click!();
    await flow.mock.results.at(-1)?.value;
  }
  await clickButton('立即下载并更新');
  expect(onFlushBeforeInstall).toHaveBeenCalledExactlyOnceWith('auto');
  expect(install).not.toHaveBeenCalled();
  expect(editor).not.toHaveBeenCalled();
  expect(prompt).toBe(true);
  await clickButton(mode === 'save' ? '保存并安装更新' : '不保存直接更新');
  expect(onFlushBeforeInstall).toHaveBeenLastCalledWith(mode);
  expect(editor).toHaveBeenCalledExactlyOnceWith(mode === 'save');
  expect(install).toHaveBeenCalledOnce();
});
