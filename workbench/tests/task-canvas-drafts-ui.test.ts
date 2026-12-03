import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { TaskApp } from '../src/tasks/TaskApp';
import { createInitialWorkspace, mutateWorkspace } from '../src/tasks/model';
import type { Operation } from '../src/tasks/types';

let unmount: (() => Promise<void>) | undefined;
beforeEach(() => { history.replaceState(null,'','/'); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear(); sessionStorage.clear(); vi.stubGlobal('requestAnimationFrame', () => 1); });
afterEach(async () => { await unmount?.(); unmount = undefined; localStorage.clear(); vi.unstubAllGlobals(); });

async function openCanvas() {
  let workspace = createInitialWorkspace();
  const operations: Operation[] = [];
  let rejectSave = false;
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    let data: unknown = {};
    if (path === '/api/workspace') data = workspace;
    if (path === '/api/v1/workflows/state') data = {workflows:[]};
    if (path === '/api/model-connections' || path === '/api/v1/workflows/catalog') data = [];
    if (path === '/api/mutate') {
      if (rejectSave) return {ok: false, json: async () => ({error:'稍后重试'})};
      const {operation} = JSON.parse(String(options?.body));
      operations.push(operation);
      data = workspace = mutateWorkspace(workspace, operation);
    }
    return { ok: true, json: async () => data };
  });
  const el = document.createElement('div');
  document.body.appendChild(el);
  async function mount() {
    const root = createRoot(el);
    unmount = async () => { await act(async () => root.unmount()); el.remove(); };
    await act(async () => root.render(createElement(ReactFlowProvider, null, createElement(TaskApp))));
    const planner = Array.from(el.querySelectorAll('button')).find(button => button.textContent === '任务编排');
    if (!planner) throw Error('任务编排入口缺失');
    await act(async () => planner.click());
  }
  await mount();
  const button = (label: string) => {
    const match = [...el.querySelectorAll('button')].find(item => item.title === label || item.getAttribute('aria-label') === label);
    if (!match) throw new Error('Missing button: ' + label);
    return match;
  };
  const click = async (label: string) => {
    if (label.startsWith('查看任务：')) {
      const project = el.querySelector<HTMLButtonElement>('[aria-label="展开：研究 Cu 表面反应路径"]');
      if (project) await act(async () => project.click());
    }
    await act(async () => button(label).click());
  };
  const notes = () => el.querySelector<HTMLTextAreaElement>('textarea[aria-label="研究笔记"]')!;
  async function edit(value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(notes(), value);
      notes().dispatchEvent(new Event('input', {bubbles:true}));
    });
  }
  const key = async (target: EventTarget, value: string, options: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', {key:value, bubbles:true, cancelable:true, ...options});
    await act(async () => { target.dispatchEvent(event); });
    return event;
  };
  return {el, click, edit, notes, key, operations, fail: (value: boolean) => { rejectSave = value; },
    restart: async () => { await unmount!(); document.body.appendChild(el); await mount(); }};
}

it('recovers independent task drafts after switching, closing and restarting; only confirms a successful save', async () => {
  const ui = await openCanvas();
  const first = '查看任务：构建 NEB 初始路径', second = '查看任务：执行 NEB 计算';
  await ui.click(first); await ui.edit('原子映射已确认');
  expect(ui.el.querySelector('.save-state')!.textContent).toContain('1 个任务有未提交草稿');
  await ui.click(second);
  expect(ui.notes().value).toBe('');
  await ui.edit('第二个草稿'); await ui.click('关闭任务详情');
  expect(ui.el.querySelector('.save-state')!.textContent).toContain('2 个任务有未提交草稿');
  await ui.restart(); await ui.click(first);
  expect(ui.notes().value).toBe('原子映射已确认');
  ui.fail(true);
  await ui.key(ui.notes(), 's', {ctrlKey:true});
  expect(ui.notes().value).toBe('原子映射已确认');
  expect(ui.el.querySelector('.save-state')!.textContent).toContain('2 个任务有未提交草稿');
  ui.fail(false);
  await ui.key(ui.notes(), 's', {metaKey:true});
  expect(ui.operations).toMatchObject([{type:'updateTask', patch:{notes:'原子映射已确认'}}]);
  expect(Object.keys((ui.operations[0] as Extract<Operation,{type:'updateTask'}>).patch)).toEqual(['notes']);
  expect(ui.el.querySelector('.save-state')!.textContent).toContain('1 个任务有未提交草稿');
  await ui.click(second); expect(ui.notes().value).toBe('第二个草稿');
  await ui.edit(''); expect(ui.el.querySelector('.save-state')!.textContent).toBe('已保存到本机');
});

it('focuses search with slash from the canvas and preserves text, IME and other shortcuts', async () => {
  const ui = await openCanvas();
  const search = ui.el.querySelector('input[aria-label="搜索任务"]');
  expect((await ui.key(document.body, '/')).defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(search);
  await ui.click('查看任务：构建 NEB 初始路径');
  ui.notes().focus();
  expect((await ui.key(ui.notes(), '/')).defaultPrevented).toBe(false);
  expect(document.activeElement).toBe(ui.notes());
  expect((await ui.key(document.body, '/', {isComposing:true})).defaultPrevented).toBe(false);
  expect((await ui.key(document.body, 's', {ctrlKey:true})).defaultPrevented).toBe(false);
  await ui.click('经验流程库');
  expect((await ui.key(document.body, '/')).defaultPrevented).toBe(false);
});

it('retains a draft in the window and warns on close if local draft storage is full', async () => {
  const ui = await openCanvas();
  await ui.click('查看任务：构建 NEB 初始路径');
  const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw Error('quota'); });
  try {
    await ui.edit('磁盘空间不足时的草稿');
    expect(ui.el.textContent).toContain('本机暂存失败');
    expect(window.dispatchEvent(new Event('beforeunload', {cancelable:true}))).toBe(false);
    await ui.click('关闭任务详情'); await ui.click('查看任务：构建 NEB 初始路径');
    expect(ui.notes().value).toBe('磁盘空间不足时的草稿');
    await ui.key(ui.notes(), 's', {ctrlKey:true});
    expect(ui.el.querySelector('.save-state')!.textContent).toBe('已保存到本机');
    expect(window.dispatchEvent(new Event('beforeunload', {cancelable:true}))).toBe(true);
  } finally { write.mockRestore(); }
});
