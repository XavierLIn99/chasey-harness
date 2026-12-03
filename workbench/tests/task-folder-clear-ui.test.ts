import { act, createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FolderPage } from '../src/tasks/ArcherStorage';
import type { DirectoryListing } from '../src/tasks/storage';

type Preview = { roots: number; branches: number };
const preferences = 'chasey.folders.v1';
const listing = (path: string): DirectoryListing => ({ path, entries: [], savedAt: '2026-12-01T10:00:00Z', truncated: false });
let close: () => Promise<void>;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear(); });
afterEach(async () => { await close?.(); localStorage.clear(); vi.unstubAllGlobals(); });

async function show(initial = 'archer2', preview = async (): Promise<Preview> => ({ roots: 1, branches: 2 })) {
  const roots: Record<string, DirectoryListing[]> = {
    local: [listing('/local/keep')], archer2: [listing('/old/C1')], active: [listing('/work/active')],
  };
  localStorage.setItem(preferences, JSON.stringify({ host: initial, paths: { local: '/local/keep', archer2: '/old/C1' } }));
  const clear = vi.fn(async (host: string) => {
    roots[host] = [];
    return { hosts: ['local', 'active', ...(roots.archer2.length ? ['archer2'] : [])] };
  });
  const request = vi.fn(async (url: string, body?: { path?: string; confirmHost?: string }) => {
    if (url === 'storage/hosts') return ['local', 'archer2', 'active'];
    const [, host, method] = url.split('?')[0].split('/');
    if (method === 'cache') {
      if (!body) return preview();
      expect(body.confirmHost).toBe(host);
      return clear(host);
    }
    if (method === 'branches') return body ? roots[host].find(item => item.path === body.path) : roots[host];
    if (method === 'advice') return { advice: null, running: false };
    if (method === 'home') throw Error('unexpected home read');
    return roots[host];
  });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const tree = createRoot(container);
  const props: ComponentProps<typeof FolderPage> = {
    request: request as ComponentProps<typeof FolderPage>['request'], onHosts: () => {},
    assistant: { id: 'codex', name: 'Codex', state: 'installed' },
  };
  await act(async () => { tree.render(createElement(FolderPage, props)); });
  close = async () => { await act(async () => tree.unmount()); container.remove(); };
  function button(label: string) {
    const match = Array.from(container.querySelectorAll('button')).find(b => b.textContent === label);
    if (!match) throw Error('Missing button: ' + label);
    return match;
  }
  const click = async (label: string) => { await act(async () => button(label).click()); };
  const select = container.querySelector<HTMLSelectElement>('[aria-label="文件夹位置"]')!;
  return { container, button, click, clear, select, request };
}

it('previews host and counts, supports cancel, and clears only after explicit confirmation', async () => {
  const ui = await show();
  await ui.click('清除本机目录清单');
  const panel = ui.container.querySelector('section[aria-label="清除本机目录清单"]')!;
  expect(panel.textContent).toContain('清除 ARCHER2 的本机目录清单？');
  expect(panel.textContent).toContain('已保存的目录 1 个');
  expect(panel.textContent).toContain('已缓存的子目录 2 个');
  await ui.click('取消');
  expect(ui.clear).not.toHaveBeenCalled();
  expect(ui.container.querySelector('.file-tree-root')?.textContent).toContain('/old/C1');

  await ui.click('清除本机目录清单');
  await act(async () => {
    const confirm = ui.button('确认清除');
    confirm.click(); confirm.click();
  });
  expect(ui.clear.mock.calls).toEqual([['archer2']]);
  expect(ui.select.value).toBe('local');
  expect(Array.from(ui.select.options, option => option.value)).toEqual(['local', 'active']);
  expect(ui.container.textContent).toContain('已清除 ARCHER2 的本机目录清单。');
  expect(ui.container.querySelector('.file-tree-root')?.textContent).toContain('/local/keep');
  expect(JSON.parse(localStorage.getItem(preferences)!)).toMatchObject({ host: 'local', paths: { local: '/local/keep' } });
  expect(JSON.parse(localStorage.getItem(preferences)!).paths.archer2).toBeUndefined();
});

it('ignores a delayed count response after switching host', async () => {
  let ready!: (value: Preview) => void;
  const ui = await show('archer2', () => new Promise(ok => { ready = ok; }));
  await ui.click('清除本机目录清单');
  await act(async () => { ui.select.value = 'active'; ui.select.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(async () => ready({ roots: 1, branches: 2 }));
  expect(ui.container.querySelector('.folder-cache-preview')).toBeNull();
  expect(ui.clear).not.toHaveBeenCalled();
});

it.each(['local','active'])('clears %s without removing registered locations or automatically recreating their snapshots', async (host) => {
  const ui = await show(host);
  await ui.click('清除本机目录清单');
  await ui.click('确认清除');
  expect(ui.clear.mock.calls).toEqual([[host]]);
  expect(Array.from(ui.select.options, option => option.value)).toContain(host);
  expect(ui.select.value).toBe('local');
  expect(ui.request.mock.calls.filter(([path]) => path.endsWith('/home'))).toHaveLength(0);
  if (host === 'local') expect(ui.container.querySelector('.file-tree-root')).toBeNull();
});

it('keeps the chosen host and offers another confirmation after a failed clear', async () => {
  const ui = await show();
  ui.clear.mockRejectedValueOnce(new Error('磁盘暂时不可写'));
  await ui.click('清除本机目录清单');
  await ui.click('确认清除');
  expect(ui.select.value).toBe('archer2');
  expect(ui.container.querySelector('[role="alert"]')?.textContent).toContain('磁盘暂时不可写');
  await ui.click('确认清除');
  expect(ui.select.value).toBe('local');
});
