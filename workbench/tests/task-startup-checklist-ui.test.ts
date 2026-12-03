import { act, createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StartupChecklist } from '../src/tasks/StartupChecklist';

type Props = ComponentProps<typeof StartupChecklist>;
let cleanup: () => Promise<void>;
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(async () => { await cleanup?.(); vi.unstubAllGlobals(); });

async function fixture(autoShow = true, ready = true) {
  const summary = { autoShow, checkCount: 0, clusterCount: 0 };
  const request = vi.fn(async (path: string, body?: {autoShow: boolean}) => {
    expect(path).toBe('v1/setup-guide');
    if (body) summary.autoShow = body.autoShow;
    return { ...summary };
  });
  const rootNode = document.createElement('div');
  document.body.appendChild(rootNode);
  const root = createRoot(rootNode);
  const onNavigate = vi.fn();
  const props: Props = { request: request as Props['request'], onNavigate, manualOpenSignal: 0, workspaceReady: ready };
  let launch = 0;
  async function render(next: Partial<Props> = {}) {
    Object.assign(props, next);
    await act(async () => root.render(createElement(StartupChecklist, { ...props, key: launch })));
  }
  async function restart() { launch++; await render({manualOpenSignal: 0}); }
  async function click(name: string) {
    const button = Array.from(rootNode.querySelectorAll('button')).find(el => el.textContent === name || el.getAttribute('aria-label') === name);
    if (!button) throw new Error('Missing button ' + name);
    await act(async () => button.click());
  }
  cleanup = async () => { await act(async () => root.unmount()); rootNode.remove(); };
  await render();
  return { rootNode, summary, request, onNavigate, click, render, restart, dialog: () => rootNode.querySelector('dialog[open]') };
}

it('waits for a workspace, defers once, and remembers a completed setup after restart', async () => {
  const ui = await fixture(true, false);
  expect(ui.request).not.toHaveBeenCalled();
  await ui.render({workspaceReady: true});
  expect(ui.dialog()?.textContent).toContain('本机工作区');
  expect(ui.dialog()?.textContent).toContain('尚未选择检查项');
  await ui.click('稍后提醒');
  await ui.render({assistantStatus: '已选本机助手'});
  expect(ui.dialog()).toBeNull();
  expect(ui.request.mock.calls).toEqual([['v1/setup-guide']]);
  await ui.restart();
  expect(ui.dialog()?.textContent).toContain('已选本机助手');
  await ui.click('直接进入追追');
  expect(ui.request.mock.calls.at(-1)).toEqual(['v1/setup-guide', {autoShow: false}]);
  await ui.restart();
  expect(ui.dialog()).toBeNull();
});

it('navigates to optional settings, returns to fresh counts and can enable startup reminders again', async () => {
  const ui = await fixture(false);
  expect(ui.dialog()).toBeNull();
  await ui.render({manualOpenSignal: 1});
  await ui.click('选择检查项');
  expect(ui.onNavigate).toHaveBeenLastCalledWith('tools');
  expect(ui.dialog()).toBeNull();
  ui.summary.checkCount = 2;
  await ui.click('返回配置检查单');
  expect(ui.dialog()?.textContent).toContain('已选择 2 项');
  await ui.click('设置助手');
  expect(ui.onNavigate).toHaveBeenLastCalledWith('assistant');
  await ui.click('返回配置检查单');
  await ui.click('添加超算');
  expect(ui.onNavigate).toHaveBeenLastCalledWith('clusters');
  ui.summary.clusterCount = 1;
  await ui.click('返回配置检查单');
  expect(ui.dialog()?.textContent).toContain('已登记 1 台主机');
  expect(ui.request.mock.calls.every(args => args.length === 1)).toBe(true);
  await ui.click('下次启动时提醒');
  await ui.restart();
  expect(ui.dialog()).toBeTruthy();
});

it('shows retryable failures for a manually requested guide and keeps the dialog open when saving fails', async () => {
  const ui = await fixture(false);
  ui.request.mockRejectedValueOnce(Error('offline'));
  await ui.render({manualOpenSignal: 1});
  expect(ui.rootNode.querySelector('[role=alert]')?.textContent).toContain('无法读取');
  await ui.click('重试');
  ui.request.mockRejectedValueOnce(Error('read-only'));
  await ui.click('下次启动时提醒');
  expect(ui.dialog()?.querySelector('[role=alert]')?.textContent).toContain('未能保存');
  expect(ui.summary.autoShow).toBe(false);
  await act(async () => { ui.dialog()!.dispatchEvent(new Event('cancel', {cancelable: true})); });
  expect(ui.dialog()).toBeNull();
});
