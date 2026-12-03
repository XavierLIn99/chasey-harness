import { act, createElement, StrictMode, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { DirectoryTreeView } from '../src/tasks/DirectoryTreeView';
import type { DirectoryEntry, DirectoryListing } from '../src/tasks/storage';

function listing(path: string, rows: [string, DirectoryEntry['kind']][], truncated = false): DirectoryListing {
  return { path, entries: rows.map(([name, kind]) => ({ name, kind, bytes: 0, modified: 0 })), savedAt: '', truncated };
}
async function tree(props: ComponentProps<typeof DirectoryTreeView>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  const root = createRoot(host);
  async function render(changes: Partial<typeof props> = {}) {
    props = { ...props, ...changes };
    await act(async () => root.render(createElement(StrictMode, {}, createElement(DirectoryTreeView, props))));
  }
  await render();
  return { host, render, click: (name: string) => act(async () => {
    const item = [...host.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === name);
    expect(item, name).toBeDefined();
    item!.click();
  }), close: async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); } };
}

it('reveals only reachable branches, leaves links alone, and preserves manually collapsed previews', async () => {
  const calc = listing('/calc', [['GO', 'directory'], ['latest', 'link']]);
  const snapshots = [listing('/calc/GO', [['run', 'directory']]), listing('/calc/GO/run', [['04', 'directory']]),
    listing('/calc/GO/run/04', [['next', 'directory']]), listing('/calc/GO/run/04/next', [['OSZICAR', 'file']]),
    listing('/calc/latest', [['orphan', 'file']])];
  const readBranch = vi.fn(async () => {});
  const ui = await tree({ root: calc, snapshots, readBranch, initialExpandedPaths: ['/calc/GO'] });
  try {
    expect(ui.host.textContent).toContain('run');
    expect(ui.host.textContent).not.toContain('orphan');
    expect(readBranch).not.toHaveBeenCalled();
    await ui.click('收起 GO');
    await ui.render({ initialExpandedPaths: ['/calc/GO'] });
    expect(ui.host.textContent).not.toContain('run');
    await ui.click('展开 GO');
    await ui.click('展开 run');
    await ui.click('展开 04');
    await ui.click('展开 next');
    expect(ui.host.textContent).toContain('OSZICAR');
    expect(readBranch.mock.calls).toEqual([['/calc/GO'], ['/calc/GO/run'], ['/calc/GO/run/04'], ['/calc/GO/run/04/next']]);
    await ui.click('收起 GO');
    await ui.click('展开 GO');
    expect(ui.host.textContent).toContain('OSZICAR');
    expect(readBranch).toHaveBeenCalledTimes(4);
  } finally { await ui.close(); }
});

it('keeps cached listings through a branch failure and ignores superseded replies after refresh', async () => {
  const calc = listing('/calc', [['GO', 'directory'], ['jobs', 'directory']]);
  const cached = listing('/calc/GO', [['old.out', 'file']], true);
  const deferred = () => {
    let reject!: (reason: Error) => void, resolve!: () => void;
    const promise = new Promise<void>((ok, no) => { resolve = ok; reject = no; });
    return { promise, reject, resolve };
  };
  const first = deferred(), renewed = deferred(), retry = deferred();
  const readBranch = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(renewed.promise).mockReturnValueOnce(retry.promise);
  const ui = await tree({ root: calc, snapshots: [cached], readBranch });
  try {
    await ui.click('展开 GO');
    expect(ui.host.textContent).toContain('old.out');
    expect(ui.host.textContent).toContain('仅显示前 1 项');
    await ui.render({ refreshKey: 1 });
    await act(async () => first.reject(Error('过期错误')));
    expect(ui.host.textContent).not.toContain('过期错误');
    await act(async () => renewed.reject(Error('读取失败')));
    expect(ui.host.textContent).toContain('当前显示已保存的清单');
    await ui.click('重试读取 GO');
    await act(async () => retry.resolve());
    await ui.render({ snapshots: [listing('/calc/GO', [])] });
    expect(ui.host.textContent).toContain('空目录');
    expect(ui.host.textContent).not.toContain('读取失败');
    expect(readBranch).toHaveBeenCalledTimes(3);
  } finally { await ui.close(); }
});
