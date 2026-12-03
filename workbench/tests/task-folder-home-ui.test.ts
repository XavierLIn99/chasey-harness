import { act, createElement, StrictMode, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FolderPage } from '../src/tasks/ArcherStorage';
import type { DirectoryListing } from '../src/tasks/storage';

function listing(path: string): DirectoryListing {
  return { path, entries: [], savedAt: new Date().toISOString(), truncated: false };
}
function pending<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>(resolve => { finish = resolve; });
  return { promise, finish };
}
const roots = new Map<string, DirectoryListing[]>();
let close: () => Promise<void>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  roots.clear();
});
afterEach(async () => {
  await close?.();
  localStorage.clear();
  vi.unstubAllGlobals();
});
async function show(initialHost: string, homeRead: (host: string) => Promise<DirectoryListing[]>) {
  localStorage.setItem('chasey.folders.v1', JSON.stringify({ host: initialHost }));
  const request = vi.fn(async (path: string, body?: { path: string }) => {
    if (path === 'storage/hosts') return ['local', 'kathleen', 'other'];
    const [route] = path.split('?');
    const [, host, method] = route.split('/');
    const saved = roots.get(host) ?? [];
    if (method === 'home') return homeRead(host);
    if (method === 'branches') return body ? saved.find(item => item.path === body.path) : saved;
    if (method === 'advice') return { advice: null, running: false };
    return body ? [listing(body.path), ...saved] : saved;
  });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const onHosts = vi.fn();
  const props: ComponentProps<typeof FolderPage> = {
    request: request as ComponentProps<typeof FolderPage>['request'], onHosts,
    assistant: { id: 'codex', name: 'Codex', state: 'installed' },
  };
  close = async () => { await act(async () => root.unmount()); host.remove(); };
  await act(async () => root.render(createElement(StrictMode, {}, createElement(FolderPage, props))));
  function button(name: string) {
    return Array.from(host.querySelectorAll('button')).find(b => b.textContent === name)!;
  }
  async function selectHost(value: string) {
    const select = host.querySelector<HTMLSelectElement>('[aria-label="文件夹位置"]')!;
    await act(async () => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); });
  }
  return { host, request, onHosts, button, selectHost };
}

it('opens a remote home once on first selection, directly under the location, and never scans an unselected local home', async () => {
  const home = pending<DirectoryListing[]>();
  const read = vi.fn(() => home.promise);
  const ui = await show('local', read);
  expect(read).not.toHaveBeenCalled();
  await ui.selectHost('kathleen');
  expect(ui.host.querySelector('section[aria-label="文件树"]')?.textContent).toContain('正在读取 kathleen 的主目录');
  expect(read.mock.calls).toEqual([['kathleen']]);
  await act(async () => home.finish([listing('/remote/user abc')]));
  expect(ui.host.querySelector('.file-tree-root')?.textContent).toContain('/remote/user abc');
  expect(ui.button('打开主目录')).toBeTruthy();
  expect(ui.request.mock.calls.filter(([path, body]) => path.endsWith('/branches') && body)).toHaveLength(0);
});

it('reuses a saved root and permits retry and connection help for a first-time disconnected host', async () => {
  roots.set('other', [listing('/work/C1')]);
  const read = vi.fn().mockRejectedValueOnce(Error('请先登录 kathleen。')).mockResolvedValue([listing('/home/kathleen')]);
  const ui = await show('other', read);
  expect(read).not.toHaveBeenCalled();
  expect(ui.host.querySelector('.file-tree-root')?.textContent).toContain('/work/C1');
  await ui.selectHost('kathleen');
  expect(ui.host.querySelector('[role="alert"]')?.textContent).toBe('请先登录 kathleen。');
  await act(async () => ui.button('前往超算资源').click());
  expect(ui.onHosts).toHaveBeenCalledOnce();
  await act(async () => ui.button('重试读取主目录').click());
  expect(ui.host.querySelector('[role="alert"]')).toBeNull();
  expect(ui.host.querySelector('.file-tree-root')?.textContent).toContain('/home/kathleen');
  expect(read).toHaveBeenCalledTimes(2);
});

it('keeps the manually typed path and chosen directory after a delayed home response', async () => {
  const home = pending<DirectoryListing[]>();
  const ui = await show('kathleen', () => home.promise);
  const input = ui.host.querySelector<HTMLInputElement>('input[required]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '/work/mine');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => home.finish([listing('/home/delayed')]));
  expect(input.value).toBe('/work/mine');
  expect(ui.host.querySelector('.file-tree-root')).toBeNull();
  await act(async () => ui.button('读取文件夹').click());
  expect(ui.host.querySelector('.file-tree-root')?.textContent).toContain('/work/mine');
});

it('discards a home response when the user switches to another host', async () => {
  const home = pending<DirectoryListing[]>();
  const ui = await show('kathleen', () => home.promise);
  await ui.selectHost('local');
  await act(async () => home.finish([listing('/home/stale')]));
  expect(ui.host.textContent).not.toContain('/home/stale');
  expect(JSON.parse(localStorage.getItem('chasey.folders.v1')!).host).toBe('local');
});

it('opens a project folder on its exact host and reads the requested path over a previously remembered root', async () => {
  localStorage.setItem('chasey.folders.v1',JSON.stringify({host:'local',paths:{remote:'/other'},hiddenHosts:['remote']}));
  const requested=vi.fn(async (path:string, body?:{path:string})=>{
    if(path==='storage/hosts') return ['local','remote'];
    if(path==='storage/remote') return body ? [listing(body.path),listing('/other')] : [listing('/other')];
    if(path.startsWith('storage/remote/branches')) return [];
    if(path.includes('/advice?')) return {advice:null,running:false};
    throw Error('Unexpected route '+path);
  });
  const element=document.createElement('div');document.body.appendChild(element);
  const root=createRoot(element);
  close=async()=>{await act(async()=>root.unmount());element.remove();};
  await act(async()=>root.render(createElement(FolderPage,{
    initialFolder:{host:'remote',path:'/work/chosen'},
    assistant:{id:'codex',name:'Codex',state:'installed'},onHosts:()=>{},
    request:requested as ComponentProps<typeof FolderPage>['request'],
  })));
  expect(element.querySelector<HTMLSelectElement>('[aria-label="文件夹位置"]')!.value).toBe('remote');
  expect(element.querySelector('.file-tree-root')?.textContent).toContain('/work/chosen');
  expect(requested.mock.calls).toContainEqual(['storage/remote',{path:'/work/chosen'}]);
  expect(requested.mock.calls.some(([path])=>path.endsWith('/home')||path.startsWith('storage/local'))).toBe(false);
  expect(JSON.parse(localStorage.getItem('chasey.folders.v1')!).hiddenHosts).toEqual(['remote']);
});
