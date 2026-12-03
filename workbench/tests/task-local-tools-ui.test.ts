import { act, createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LocalTools } from '../src/tasks/LocalTools';
import type { LocalTool, LocalToolsState } from '../src/tasks/local-tools';
import type { PersonalCheck, PersonalCheckReport } from '../src/tasks/personal-checks';

let cleanup: (() => Promise<void>) | undefined;
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(async () => { await cleanup?.(); vi.unstubAllGlobals(); });

const ase: PersonalCheck = { id: 'ase', name: 'ASE', kind: 'python', module: 'ase' };
const vesta: PersonalCheck = { id: 'vesta', name: 'VESTA', kind: 'app' };
type Body = { action?: string; item?: PersonalCheck; tool?: LocalTool; id?: string; enabled?: boolean };

async function mount(initial: LocalToolsState = { enabled: false, tools: [] }, initialList: PersonalCheck[] = [], initialFailure = '') {
  let state = initial;
  let items = initialList;
  let fail = initialFailure;
  const request = vi.fn(async (url: string, input?: Body) => {
    if (url === fail) throw Error('请求中断');
    if (url === 'v1/local-tools/settings') return state;
    if (url === 'v1/personal-checks') {
      if (input?.action === 'upsert') items = [...items.filter(i => i.id !== input.item!.id), input.item!];
      if (input?.action === 'remove') items = items.filter(i => i.id !== input.id);
      return { items };
    }
    if (url === 'v1/personal-checks/environments') return { options: [{label:'Conda · analysis',path:'/env/analysis/bin/python'}] };
    if (url === 'v1/personal-checks/run') return { checkedAt:'2026-12-03T09:00:00Z', items: items.filter(i => !input?.id || i.id === input.id).map(item => ({
      ...item, path: item.path ?? (item.kind === 'python' ? '/bin/python' : '/app/' + item.name),
      status:'found', message: '找到了 ' + item.name,
    })) } satisfies PersonalCheckReport;
    if (url === 'v1/local-tools/check') return { ok: true, message: '本机可以找到此工具。' };
    if (url !== 'v1/local-tools') throw Error('unknown endpoint');
    if (input?.action === 'setEnabled') state = { ...state, enabled: Boolean(input.enabled) };
    if (input?.action === 'upsert') state = { ...state, tools: [...state.tools.filter(x => x.id !== input.tool!.id), input.tool!] };
    if (input?.action === 'remove') state = { ...state, tools: state.tools.filter(x => x.id !== input.id) };
    return state;
  });
  const rootNode = document.createElement('div');
  document.body.appendChild(rootNode);
  const root = createRoot(rootNode);
  await act(async () => root.render(createElement(LocalTools, { request: request as ComponentProps<typeof LocalTools>['request'] })));
  cleanup = async () => { await act(async () => root.unmount()); rootNode.remove(); };
  function click(text: string, scope: ParentNode = rootNode) {
    const el = Array.from(scope.querySelectorAll('button')).find(b => b.textContent === text);
    if (!el) throw Error('Missing ' + text);
    return act(async () => el.click());
  }
  function choose(value: string, label?: string) {
    const el = label ? Array.from(rootNode.querySelectorAll('label')).find(l => l.textContent?.startsWith(label))!.querySelector('select')! : rootNode.querySelector('select')!;
    expect([...el.options].some(o => o.value === value)).toBe(true);
    return act(async () => { el.value = value; el.dispatchEvent(new Event('change', {bubbles:true})); });
  }
  async function fill(label: string, value: string) {
    const el = Array.from(rootNode.querySelectorAll('label')).find(l => l.textContent === label)!.querySelector('input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el, value);
      el.dispatchEvent(new Event('input',{bubbles:true}));
    });
  }
  function row(name: string) {
    return Array.from(rootNode.querySelectorAll('li')).find(el => el.getAttribute('aria-label') === name)!;
  }
  return { rootNode, request, click, choose, fill, row, list: () => items, fail: (path:string) => { fail = path; }, state: () => state, external: (next: LocalToolsState) => { state = next; } };
}

it('registers a chosen library, checks only on demand, and preserves its ID across edits', async () => {
  const ui = await mount();
  expect(ui.request.mock.calls.map(([url]) => url).sort()).toEqual(['v1/local-tools/settings','v1/personal-checks']);
  expect(ui.rootNode.textContent).not.toContain('添加工具');
  await ui.click('已关闭'); await ui.click('添加工具'); await ui.choose('ase');
  await ui.fill('Python 解释器路径','/sample/env/bin/python'); await ui.click('保存工具');
  const tool = ui.state().tools[0];
  expect(tool).toMatchObject({ name:'ASE', module:'ase', kind:'python', path:'/sample/env/bin/python' });
  expect(ui.request.mock.calls.some(([url]) => url.endsWith('/check'))).toBe(false);
  await ui.click('检查');
  expect(ui.rootNode.textContent).toContain('本机可以找到此工具');
  await ui.click('编辑'); await ui.fill('显示名称','另一套环境'); await ui.click('保存工具');
  expect(ui.state().tools.map(({id,name}) => [id,name])).toEqual([[tool.id,'另一套环境']]);
  await ui.click('已开启');
  expect(ui.rootNode.textContent).toContain('/sample/env/bin/python');
  expect(ui.rootNode.querySelector('[role="switch"]')?.getAttribute('aria-checked')).toBe('false');
  expect(ui.rootNode.textContent).not.toContain('复制给助手');
});

it('opens an empty personal list despite existing shared registrations and only checks selected items', async () => {
  const old:LocalTool = {id:'other',name:'他已分享的工具',kind:'app',path:'/app/other'};
  const ui = await mount({enabled:true,tools:[old]});
  expect(ui.rootNode.querySelector('.personal-check-list')).toBeNull();
  expect(ui.rootNode.textContent).not.toContain('检查全部');
  await ui.click('添加检查项'); await ui.choose('conda'); await ui.click('保存检查项');
  const [conda] = ui.list();
  expect(conda).toMatchObject({id:expect.stringMatching(/^conda-[a-z0-9]+$/),name:'Conda',kind:'conda'});
  expect(ui.request.mock.calls.filter(([url]) => url.endsWith('/run'))).toHaveLength(0);
  await ui.click('检查全部');
  expect(ui.request.mock.lastCall).toEqual(['v1/personal-checks/run',{}]);
  expect(ui.row('Conda').textContent).toContain('找到了 Conda');
  expect(ui.state().tools).toEqual([old]);
  await ui.click('保存供助手使用',ui.row('Conda'));
  expect(ui.state().tools).toEqual([old,{id:conda.id,name:'Conda',kind:'app',path:'/app/Conda'}]);
  expect(ui.row('Conda').textContent).toContain('已共享');
});

it('lists named environments on demand, binds a single check and discards its previous result when edited', async () => {
  const ui = await mount(undefined, [ase,vesta]);
  await ui.click('检查全部'); expect(ui.row('VESTA').textContent).toContain('已找到');
  await ui.click('编辑',ui.row('ASE'));
  await ui.choose('environment','Python 环境');
  expect(ui.rootNode.textContent).toContain('Conda · analysis');
  await ui.choose('/env/analysis/bin/python','已发现的环境'); await ui.click('保存检查项');
  expect(ui.list().find(item => item.id === 'ase')?.path).toBe('/env/analysis/bin/python');
  expect(ui.row('ASE').textContent).toContain('待检查');
  expect(ui.row('VESTA').textContent).toContain('已找到');
  await ui.click('检查',ui.row('ASE'));
  expect(ui.request.mock.lastCall).toEqual(['v1/personal-checks/run',{id:'ase'}]);
  expect(ui.row('ASE').textContent).toContain('/env/analysis/bin/python');
  expect(ui.row('ASE').textContent).not.toContain('保存供助手使用');
  await ui.click('编辑',ui.row('ASE')); await ui.choose('auto','Python 环境'); await ui.click('保存检查项');
  expect(ui.list().find(item => item.id === 'ase')?.path).toBeUndefined();
});

it('creates a custom library and an app, rejects duplicates and removes only the chosen entry', async () => {
  const ui = await mount(undefined,[ase]);
  await ui.click('添加检查项'); await ui.choose('ase'); await ui.click('保存检查项');
  expect(ui.rootNode.querySelector('[role="alert"]')?.textContent).toContain('已有相同工具');
  expect(ui.list()).toEqual([ase]);
  await ui.choose('custom-module'); await ui.fill('检查项名称','画图'); await ui.fill('导入模块名','matplotlib'); await ui.click('保存检查项');
  expect(ui.list()[1]).toMatchObject({name:'画图',module:'matplotlib',kind:'python'});
  await ui.click('添加检查项'); await ui.choose('custom-app'); await ui.fill('检查项名称','结构工具'); await ui.fill('应用路径','/opt/Structure.app'); await ui.click('保存检查项');
  expect(ui.list()[2]).toMatchObject({name:'结构工具',path:'/opt/Structure.app',kind:'app'});
  await ui.click('移除',ui.row('ASE')); await ui.click('取消',ui.row('ASE')); expect(ui.list()).toHaveLength(3);
  await ui.click('移除',ui.row('ASE')); await ui.click('确认移除',ui.row('ASE'));
  expect(ui.list().map(i=>i.name)).toEqual(['画图','结构工具']);
});

it('retries a failed targeted check while preserving the other result and earlier shared entries', async () => {
  const custom: LocalTool={id:'vesta',name:'我的应用',kind:'app',path:'/app/custom'};
  const ui = await mount({enabled:true,tools:[custom]},[vesta,ase]);
  await ui.click('检查全部'); ui.fail('v1/personal-checks/run');
  await ui.click('检查',ui.row('VESTA'));
  expect(ui.rootNode.querySelector('[role="alert"]')?.textContent).toContain('请求中断');
  expect(ui.row('VESTA').textContent).not.toContain('保存供助手使用');
  expect(ui.row('ASE').textContent).toContain('已找到');
  ui.fail(''); await ui.click('检查',ui.row('VESTA')); await ui.click('保存供助手使用',ui.row('VESTA'));
  expect(ui.state().tools[0]).toEqual(custom); expect(ui.state().tools[1].id).not.toBe('vesta');
  expect(ui.row('VESTA').textContent).toContain('已共享');
});

it('accepts a native picker result, refreshes assistant changes and removes only after confirmation', async () => {
  const postMessage = vi.fn(async () => '/Applications/Example.app');
  vi.stubGlobal('webkit', { messageHandlers: { chaseyLocalAssistant: { postMessage } } });
  const ui = await mount({enabled:true,tools:[]});
  await ui.click('添加工具'); await ui.choose('app');
  const longName = 'Visualization-'.repeat(6);
  await ui.fill('显示名称',longName); await ui.click('选择文件'); await ui.click('保存工具');
  expect(postMessage.mock.calls).toEqual([[{kind:'app',action:'choose-tool'}]]);
  expect(ui.state().tools[0]).toMatchObject({ name:longName, path:'/Applications/Example.app',kind:'app' });
  expect(ui.state().tools[0].id.length).toBeLessThanOrEqual(64);
  const external: LocalTool = {id:'library',name:'自选库',kind:'python',module:'example',path:'/opt/test/python'};
  ui.external({enabled:true,tools:[external]}); await ui.click('刷新列表');
  expect(ui.rootNode.textContent).toContain('自选库'); expect(ui.rootNode.textContent).not.toContain(longName);
  await ui.click('移除'); await ui.click('取消'); expect(ui.state().tools).toHaveLength(1);
  await ui.click('移除'); await ui.click('确认移除'); expect(ui.state().tools).toEqual([]);
});

it('recovers from a failed initial read and keeps an edited definition available after a save failure', async () => {
  const ui = await mount(undefined,[ase],'v1/personal-checks');
  expect(ui.rootNode.querySelector('[role="alert"]')?.textContent).toContain('请求中断');
  ui.fail(''); await ui.click('重新读取');
  await ui.click('编辑',ui.row('ASE'));
  ui.fail('v1/personal-checks/environments'); await ui.choose('environment','Python 环境');
  expect(ui.row('ASE').querySelector('[role="alert"]')?.textContent).toContain('请求中断');
  ui.fail(''); await ui.click('重新查找环境'); await ui.choose('/env/analysis/bin/python','已发现的环境');
  ui.fail('v1/personal-checks'); await ui.click('保存检查项');
  expect(ui.row('ASE').querySelector('form')).not.toBeNull(); expect(ui.list()).toEqual([ase]);
  ui.fail(''); await ui.click('保存检查项');
  expect(ui.list()).toEqual([{...ase,path:'/env/analysis/bin/python'}]);
});
