import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createInitialWorkspace } from '../src/tasks/model';
import { NodeNavigator } from '../src/tasks/NodeNavigator';

const ws = createInitialWorkspace();
const tasks: [string, string | null][] = [
  ['课题甲', null], ['阶段一', '课题甲'], ['步骤甲', '阶段一'], ['子任务', '步骤甲'], ['第五层', '子任务'],
  ['阶段二', '课题甲'], ['另一个子任务', '阶段二'], ['课题乙', null], ['项目乙任务', '课题乙'],
];
const workspace = {...ws, tasks: tasks.map(([id, parentId]) => ({...ws.tasks[0], id, parentId, title: id}))};
let dispose: (() => Promise<void>) | undefined;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(async () => { await dispose?.(); dispose = undefined; vi.unstubAllGlobals(); });

async function openNavigator(nodeId: string) {
  const el = document.body.appendChild(document.createElement('div'));
  const root = createRoot(el);
  dispose = async () => { await act(async () => root.unmount()); el.remove(); };
  const onNavigate = vi.fn((id: string) => render(id));
  const render = (id: string) => root.render(createElement(NodeNavigator, {workspace, projectId: '课题甲', nodeId: id, onNavigate}));
  await act(async () => render(nodeId));
  function item(title: string) {
    const button = el.querySelector<HTMLButtonElement>(`[role="treeitem"][aria-label="${title}"]`);
    if (!button) throw Error('找不到任务 ' + title);
    return button;
  }
  const visible = () => [...el.querySelectorAll('[role="treeitem"]')].map(button => button.getAttribute('aria-label'));
  const key = async (input: string) => act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', {key: input, bubbles: true, cancelable: true}));
  });
  return {el, render, item, visible, key, onNavigate};
}

it('reveals a fifth-level selection and only shows the selected project', async () => {
  const ui = await openNavigator('第五层');
  expect(ui.visible()).toEqual(['课题甲', '阶段一', '步骤甲', '子任务', '第五层', '阶段二']);
  expect(ui.item('第五层').getAttribute('aria-level')).toBe('5');
  expect(ui.item('第五层').getAttribute('aria-selected')).toBe('true');
  await act(async () => ui.render('另一个子任务'));
  expect(ui.item('阶段二').getAttribute('aria-expanded')).toBe('true');
  expect(ui.item('另一个子任务').tabIndex).toBe(0);
});

it('navigates with arrow keys and maintains a visible selection when folding an ancestor', async () => {
  const ui = await openNavigator('第五层');
  await act(async () => ui.item('第五层').focus());
  await ui.key('ArrowLeft');
  expect(document.activeElement).toBe(ui.item('子任务'));
  await ui.key('ArrowLeft');
  expect(ui.onNavigate).toHaveBeenCalledWith('子任务');
  expect(ui.visible()).not.toContain('第五层');
  expect(ui.item('子任务').getAttribute('aria-selected')).toBe('true');
  await ui.key('ArrowRight');
  await ui.key('ArrowRight');
  expect(document.activeElement).toBe(ui.item('第五层'));
  await ui.key('End');
  expect(document.activeElement).toBe(ui.item('阶段二'));
  await ui.key('Home');
  expect(document.activeElement).toBe(ui.item('课题甲'));
  await ui.key('ArrowDown');
  expect(document.activeElement).toBe(ui.item('阶段一'));
  await ui.key('ArrowUp');
  expect(document.activeElement).toBe(ui.item('课题甲'));
});

it('can open the compact navigation and dismiss it after choosing a node', async () => {
  const ui = await openNavigator('课题甲');
  const toggle = ui.el.querySelector<HTMLButtonElement>('button[aria-controls]')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  await act(async () => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  await act(async () => ui.item('阶段二').click());
  expect(ui.onNavigate).toHaveBeenCalledWith('阶段二');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(toggle.textContent).toContain('阶段二');
});
