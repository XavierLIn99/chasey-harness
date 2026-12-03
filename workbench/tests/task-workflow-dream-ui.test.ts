import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { WorkflowLibraryPage } from '../src/tasks/WorkflowLibraryPage';
import type { WorkflowRequest } from '../src/tasks/WorkflowSources';
import type { DreamState } from '../src/tasks/workflow-dreams';
import type { WorkflowVersion } from '../src/tasks/workflow-library';

const idle: DreamState = { enabled: false, running: false, nextRunAt: null, lastRun: null, error: null };
const finish = '2026-12-01T10:00:00.000Z';
const draft: WorkflowVersion = {
  kind: 'workflow', title: '声子频率检查', purpose: '核对虚频', steps: ['读取输出'], checks: ['核对频率单位'],
  evidence: [{source: 'openclaw', title: '频率测试', excerpt: '检查振动模式', locator: 'backup/test#1'}],
  version: 1, createdAt: finish, status: 'draft', note: '',
};
async function display(request: WorkflowRequest) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(WorkflowLibraryPage, { request, tasks: [], onCreatePlan: async () => {} })));
  const button = (label: string) => {
    const b = [...host.querySelectorAll('button')].find(el => el.textContent?.trim() === label);
    expect(b, label).toBeDefined();
    return b!;
  };
  const click = async (label: string) => act(async () => { button(label).click(); });
  const close = async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); };
  await click('睡眠复盘');
  return { host, click, button, close };
}

test('manual review polls a run, refreshes the library, and opens the actual draft and its evidence', async () => {
  vi.useFakeTimers();
  let state: DreamState = idle;
  let publications = 0;
  const request: WorkflowRequest = async <T>(path: string, body?: unknown) => {
    if (path.endsWith('/run')) {
      expect(body).toEqual({});
      publications++;
      state = { ...idle, running: true };
    }
    if (path.endsWith('/state')) return {
      workflows: state.lastRun ? [{id: 'sample', versions: [draft]}] : [],
    } as T;
    return state as T;
  };
  const page = await display(request);
  try {
    expect(publications).toBe(0);
    await page.click('立即复盘');
    expect(page.button('正在复盘…').disabled).toBe(true);
    state = {...idle, lastRun: { finishedAt: finish, scanned: 12, partial: 1, created: 1, entryIds: ['sample'], unchanged: false }};
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(page.host.textContent).toContain('检查了 12 个对话，新增 1 份草稿');
    expect(page.host.textContent).toContain('1 个对话未完整读取');
    await page.click('声子频率检查');
    expect(page.host.querySelector('h2')?.textContent).toBe('声子频率检查');
    expect(page.host.querySelector('summary')?.textContent).toContain('来源依据');
    expect(page.host.querySelector('code')?.textContent).toBe('backup/test#1');
    expect(publications).toBe(1);
  } finally { await page.close(); vi.useRealTimers(); }
});

test('invalid state is recoverable without assuming the setting; unchanged runs retain prior draft links', async () => {
  const enabled: DreamState = {
    ...idle, enabled: true, recentEntryIds: ['sample'], nextRunAt: finish,
    lastRun: { finishedAt: finish, scanned: 0, partial: 0, created: 0, entryIds: [], unchanged: true },
  };
  let response: unknown = {};
  const request: WorkflowRequest = async <T>(path: string, body?: unknown) => {
    if (path.endsWith('/settings')) {
      expect(body).toEqual({enabled: false});
      response = {...enabled, enabled: false, nextRunAt: null};
    }
    if (path.endsWith('/state')) return { workflows: [{id: 'sample', versions: [draft]}] } as T;
    return response as T;
  };
  const page = await display(request);
  try {
    expect(page.host.querySelector('[role=alert]')?.textContent).toContain('复盘状态不完整');
    expect(page.host.querySelector('input[type=checkbox]')).toBeNull();
    expect(page.button('立即复盘').disabled).toBe(true);
    response = enabled;
    await page.click('重新读取状态');
    expect(page.host.textContent).toContain('本次跳过扫描');
    expect(page.host.textContent).toContain('上次生成的条目');
    expect(page.button(draft.title).disabled).toBe(false);
    const checkbox = page.host.querySelector<HTMLInputElement>('input[type=checkbox]')!;
    expect(checkbox.checked).toBe(true);
    await act(async () => { checkbox.click(); });
    expect(checkbox.checked).toBe(false);
  } finally { await page.close(); }
});
