import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TaskApp } from '../src/tasks/TaskApp';
import type { Task, TaskStatus, Workspace } from '../src/tasks/types';
import type { DirectoryListing } from '../src/tasks/storage';

const date = '2026-12-01T09:00:00Z';
const runDirectory = '/work/surface/ts';
const task = (id: string, title: string, parentId: string | null, status: TaskStatus = 'todo'): Task => ({
  id, title, parentId, status, position: {x: 0, y: 0}, collapsed: false, description: '', notes: '', createdAt: date, updatedAt: date,
});
const workspace: Workspace = {
  schemaVersion: 1, name: '测试工作空间', revision: 1, updatedAt: date, dependencies: [],
  tasks: [
    task('surface', '表面催化', null), task('network', '反应网络', 'surface'), task('kinetics', '动力学', 'surface'),
    task('step', '脱氢步骤', 'network'), task('endpoint', '终态', 'step', 'done'), task('ts', '定位过渡态', 'step', 'failed'),
    task('kmc', '动力学轨迹', 'kinetics'), task('alloy', '合金扩散', null), task('hop', '迁移路径', 'alloy'),
  ],
  runs: [{id: 'prepare', taskId: 'ts', mode: 'execute', status: 'succeeded', startedAt: date,
    finishedAt: date, exitCode: 0, directory: runDirectory, output: ''}],
  jobLinks: [{host:'alpha', jobId:'1001', taskId:'ts'}, {host:'beta', jobId:'2002', taskId:'kmc'}],
};

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => {
  await cleanup?.();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  history.replaceState(null, '', '/');
});

async function openApp() {
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', () => 1);
  const requests: {path: string; method: string}[] = [];
  const listing: DirectoryListing = {path: runDirectory, entries: [], truncated: false, savedAt: date};
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    const method = options?.method ?? 'GET';
    requests.push({path, method});
    let data: unknown = {};
    if (path === '/api/workspace') data = workspace;
    if (path === '/api/model-connections' || path === '/api/v1/workflows/catalog') data = [];
    if (path === '/api/v1/assistant-preference') data = {selection: {id:'codex'}};
    if (path === '/api/runtime') data = {codex:{available:true, loggedIn:true}, storagePath:'/test'};
    if (path === '/api/clusters/monitor') data = {rows:[]};
    if (path === '/api/storage/hosts') data = ['local'];
    if (path === '/api/storage/local') data = [listing];
    if (path.startsWith('/api/storage/local/branches')) data = method === 'POST' ? listing : [];
    return {ok: true, json: async () => data};
  });
  const el = document.body.appendChild(document.createElement('div'));
  const root = createRoot(el);
  cleanup = async () => { await act(async () => root.unmount()); el.remove(); };
  await act(async () => root.render(createElement(ReactFlowProvider, null, createElement(TaskApp))));
  function panel() {
    const element = el.querySelector<HTMLElement>('section[aria-label="工作状态"]');
    expect(element, '应默认显示工作状态窗口').not.toBeNull();
    return element!;
  }
  async function click(container: Element, title: string) {
    const button = [...container.querySelectorAll('button')].find(item =>
      item.getAttribute('aria-label') === title || item.textContent?.trim() === title);
    expect(button, title).toBeDefined();
    await act(async () => button!.click());
  }
  return {el, panel, click, requests};
}

it('opens a project in the work window and scopes progress, evidence, navigation and project switches without running or editing tasks', async () => {
  const {el, panel, click, requests} = await openApp();
  const progress = () => panel().querySelector<HTMLProgressElement>('progress[aria-label="末级任务完成数"]')!;
  expect(progress().value).toBe(1);
  expect(progress().max).toBe(3);
  expect(panel().textContent).toContain('作业 1001');
  expect(panel().textContent).toContain('作业 2002');

  await click(panel(), '查看步骤：反应网络');
  expect(panel().querySelector('h2')?.textContent).toBe('反应网络');
  expect(progress().max).toBe(2);
  expect(panel().textContent).not.toContain('作业 2002');
  expect(panel().textContent).toContain('作业 1001');
  await click(panel(), '查看步骤：脱氢步骤');
  await click(panel(), '查看步骤：定位过渡态');
  expect(panel().querySelector('[aria-label="当前任务"]')?.textContent).toContain('待处理');
  expect(panel().textContent).not.toContain('动力学轨迹');
  expect(el.querySelector('[role="treeitem"][aria-selected="true"]')?.textContent).toContain('定位过渡态');
  expect(requests.filter(request => request.method !== 'GET')).toEqual([]);

  await click(panel(), runDirectory);
  expect(el.querySelector('section[aria-label="工作状态"]')).toBeNull();
  await click(el, '返回工作状态');
  expect(panel().querySelector('h2')?.textContent).toBe('定位过渡态');
  await click(panel().querySelector('nav[aria-label="任务层级"]')!, '脱氢步骤');
  expect(panel().querySelector('h2')?.textContent).toBe('脱氢步骤');

  await click(el.querySelector('[role="tree"]')!, '动力学');
  expect(panel().querySelector('h2')?.textContent).toBe('动力学');
  expect(panel().textContent).toContain('作业 2002');
  expect(panel().textContent).not.toContain(runDirectory);
  const picker = el.querySelector<HTMLSelectElement>('select[aria-label="切换课题"]')!;
  await act(async () => { picker.value = 'alloy'; picker.dispatchEvent(new Event('change', {bubbles:true})); });
  expect(panel().textContent).toContain('迁移路径');
  expect(panel().textContent).not.toContain('动力学');
  expect(panel().textContent).not.toContain('作业 1001');
  expect(el.querySelector('[role="treeitem"][aria-selected="true"]')?.textContent).toContain('合金扩散');
  // Only opening the directory explicitly may read its listing via POST.
  expect(requests.filter(({path, method}) => method !== 'GET' && path !== '/api/storage/local/branches')).toEqual([]);
});
