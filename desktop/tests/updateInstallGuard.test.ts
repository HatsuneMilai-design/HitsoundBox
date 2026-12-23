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
  const workshop = vi.fn(async () => true);
  vi.spyOn(bridge, 'createEditorFlushRequests').mockReturnValue({ request: editor, acknowledge: vi.fn() });
  vi.spyOn(bridge, 'createWorkshopDraftFlushRequests').mockReturnValue({ request: workshop, acknowledge: vi.fn() });
  let flush!: Flush;
  function Probe() {
    const shell = DesktopShell({ shownView: 'workshop', shownUserId: null });
    Children.forEach(shell.props.children, (node) => {
      if (isValidElement<{ onFlushBeforeInstall: Flush }>(node) && node.type === UpdateModal) {
        flush = node.props.onFlushBeforeInstall;
      }
    });
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return { flush, editor, workshop };
}

it.each([false, true])('stops auto install on edits during workshop save (clean again=%s)', async cleanAgain => {
  const { flush, editor, workshop } = mountShell();
  let finish!: (ok: boolean) => void;
  workshop.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = flush('auto');
  expect(workshop).toHaveBeenCalledOnce();
  useDesktopStore.getState().setEditorDirty(true);
  if (cleanAgain) useDesktopStore.getState().setEditorDirty(false);
  finish(true);
  expect(await pending).toBe(false);
  expect(editor).not.toHaveBeenCalled();
  expect(useDesktopStore.getState().editorDirty).toBe(!cleanAgain);
});

it('allows automatic installation only for an unchanged clean editor', async () => {
  const { flush, editor, workshop } = mountShell();
  useDesktopStore.getState().setEditorDirty(true);
  expect(await flush('auto')).toBe(false);
  expect(workshop).not.toHaveBeenCalled();
  useDesktopStore.getState().setEditorDirty(false);
  expect(await flush('auto')).toBe(true);
  expect(workshop).toHaveBeenCalledOnce();
  expect(editor).not.toHaveBeenCalled();
});

it.each(['save', 'discard'] as const)('sends an explicit %s only after workshop success', async mode => {
  const { flush, editor, workshop } = mountShell();
  useDesktopStore.getState().setEditorDirty(true);
  workshop.mockResolvedValueOnce(false);
  expect(await flush(mode)).toBe(false);
  expect(editor).not.toHaveBeenCalled();
  expect(useDesktopStore.getState().editorDirty).toBe(true);
  expect(await flush(mode)).toBe(true);
  expect(editor).toHaveBeenCalledExactlyOnceWith(mode === 'save');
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
  const { editor, workshop, flush } = mountShell();
  const onFlushBeforeInstall = vi.fn(flush);
  workshop.mockImplementationOnce(async () => {
    useDesktopStore.getState().setEditorDirty(true);
    return true;
  });
  const install = vi.fn();
  const check = vi.fn().mockResolvedValue({ version: '1.1.0', download: vi.fn(), install });
  updater.setUpdaterDepsForTests({ isTauri: () => true, check, checkFrontendOta: async () => null, relaunch: vi.fn() });
  await updater.checkForAppUpdate();
  const flow = vi.spyOn(updater, 'downloadAndInstallUpdate');
  let prompt = false;
  async function clickButton(label: string) {
    // Keep the modal's prompt state across the two server renders.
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
