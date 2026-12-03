import {act, createElement, type ComponentProps} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {ProjectEnvironmentSetup} from '../src/tasks/ProjectEnvironmentSetup';
import type {EnvironmentInput, ProjectRun} from '../src/tasks/project-setup';

const api = 'v1/project-environments/';
const title = '为项目创建 Python 环境';
const registered = [
  {id:'analysis',kind:'python',name:'分子分析',module:'sklearn'},
  {id:'old',kind:'python',name:'ASE',module:'ase'},
  {id:'viewer',kind:'app',name:'OVITO',path:'/Apps/OVITO.app'},
];
let cleanup: (()=>Promise<void>) | undefined;
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);sessionStorage.clear();});
afterEach(async()=>{await cleanup?.();cleanup=undefined;vi.unstubAllGlobals();vi.useRealTimers();});

function service() {
  let target = '';
  let failure = '';
  let status: ProjectRun['status'] = 'running';
  const bound = vi.fn();
  const request = vi.fn(async (url:string, body?:unknown)=>{
    if (url===failure) throw Error('无法连接项目服务');
    if (url==='v1/personal-checks') return {items:registered};
    if (url===api+'preview') {
      const input=body as EnvironmentInput;
      target=input.directory+'/'+input.name;
      return {id:'preview-17',target,kind:input.kind,executable:input.executable||'/bin/python3',packages:input.packages};
    }
    if (url===api+'start') return {id:'run-90',status:'running',stage:'正在创建环境',target};
    if (url===api+'runs/run-90') return {id:'run-90',status,target,stage:status==='running'?'正在安装库':'已结束',
      ...(status==='succeeded' && {interpreter:target+'/bin/python'}), ...(status==='failed' && {error:'环境目录已存在'})};
    if (url===api+'bind') return {items:registered};
    throw Error('未知地址 '+url);
  });
  return {request,bound,fail:(path:string)=>{failure=path;},finish:(next:ProjectRun['status'])=>{status=next;}};
}

async function mount(server:ReturnType<typeof service>) {
  const node=document.createElement('div');
  document.body.appendChild(node);
  const root=createRoot(node);
  await act(async()=>root.render(createElement(ProjectEnvironmentSetup,{
    request:server.request as ComponentProps<typeof ProjectEnvironmentSetup>['request'],onBound:server.bound,
  })));
  cleanup=async()=>{await act(async()=>root.unmount());node.remove();};
  function button(name:string) {
    const found=[...node.querySelectorAll('button')].find(el=>el.textContent===name);
    if (!found) throw Error('缺少按钮 '+name);
    return found;
  }
  function label(name:string) {
    const found=[...node.querySelectorAll('label')].find(el=>el.textContent?.startsWith(name));
    if (!found) throw Error('缺少字段 '+name);
    return found;
  }
  async function fill(name:string,value:string) {
    const input=label(name).querySelector('input')!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);
      input.dispatchEvent(new Event('input',{bubbles:true}));
    });
  }
  async function select(name:string,value:string) {
    const input=label(name).querySelector('select')!;
    await act(async()=>{input.value=value;input.dispatchEvent(new Event('change',{bubbles:true}));});
  }
  return {node,button,label,fill,select,click:(name:string)=>act(async()=>button(name).click()),
    toggle:(name:string)=>act(async()=>label(name).querySelector('input')!.click())};
}

it('previews the actual target and chosen packages, waits for confirmation and binds only selected checks',async()=>{
  const server=service();
  const postMessage=vi.fn(async()=>'/Users/me/Molecules');
  vi.stubGlobal('webkit',{messageHandlers:{chaseyLocalAssistant:{postMessage}}});
  const ui=await mount(server);
  expect(server.request).not.toHaveBeenCalled();
  await ui.click(title); await ui.click('选择文件夹');
  expect(postMessage).toHaveBeenCalledWith({action:'choose-directory'});
  expect(ui.node.textContent).not.toContain('OVITO');
  await ui.select('创建方式','conda');
  expect(ui.label('环境文件夹名').querySelector('input')?.value).toBe('.chasey-env');
  await ui.fill('可执行文件完整路径','/opt/miniforge/bin/conda');
  await ui.toggle('分子分析'); await ui.fill('PyPI 包名','scikit-learn');
  await ui.click('添加其他库'); await ui.fill('其他 PyPI 包名','numpy');
  await ui.click('预览安装方案');
  expect(server.request.mock.lastCall).toEqual([api+'preview',{kind:'conda',name:'.chasey-env',directory:'/Users/me/Molecules',executable:'/opt/miniforge/bin/conda',packages:['scikit-learn','numpy']}]);
  expect(ui.node.textContent).toContain('/Users/me/Molecules/.chasey-env'); expect(ui.node.textContent).toContain('scikit-learn、numpy');
  expect(server.request.mock.calls.some(([url])=>url===api+'start')).toBe(false);
  await ui.click('返回修改'); expect(ui.label('PyPI 包名').querySelector('input')?.value).toBe('scikit-learn');
  await ui.click('预览安装方案');
  server.finish('succeeded'); await ui.click('确认创建并安装');
  expect(server.request.mock.calls).toContainEqual([api+'start',{previewId:'preview-17'}]);
  expect(ui.node.textContent).toContain('/Users/me/Molecules/.chasey-env/bin/python');
  expect(server.request.mock.calls.some(([url])=>url===api+'bind')).toBe(false);
  await ui.click('让所选检查项使用此环境');
  expect(server.request.mock.lastCall).toEqual([api+'bind',{runId:'run-90',ids:['analysis']}]);
  expect(server.bound).toHaveBeenCalledTimes(1);
});

it('resumes an in-progress install after leaving and supports correcting a failed target',async()=>{
  const server=service();
  let ui=await mount(server);
  await ui.click(title); await ui.fill('本机项目文件夹','/work/project'); await ui.fill('环境文件夹名','trial');
  await ui.click('预览安装方案'); await ui.click('确认创建并安装');
  expect(ui.node.textContent).toContain('正在安装库');
  await cleanup?.(); cleanup=undefined;
  ui=await mount(server);server.finish('failed');
  await ui.click(title);
  expect(ui.node.textContent).toContain('环境目录已存在');
  await ui.click('修改后重试');
  expect(ui.label('环境文件夹名').querySelector('input')?.value).toBe('trial');
  await ui.fill('环境文件夹名','trial-2'); await ui.click('预览安装方案');
  expect(ui.node.textContent).toContain('/work/project/trial-2');
  expect(server.request.mock.calls.filter(([url])=>url===api+'start')).toHaveLength(1);
});

it('allows a bare venv, recovers from preview errors, and polls live progress until success',async()=>{
  vi.useFakeTimers();
  const server=service();const ui=await mount(server);
  await ui.click(title);await ui.fill('本机项目文件夹','/work/fresh');
  server.fail(api+'preview');await ui.click('预览安装方案');
  expect(ui.node.textContent).toContain('无法连接项目服务');
  server.fail('');await ui.click('预览安装方案');expect(ui.node.textContent).toContain('仅创建环境');
  await ui.click('确认创建并安装');expect(ui.node.textContent).toContain('正在安装库');
  server.finish('succeeded');await act(async()=>{await vi.advanceTimersByTimeAsync(1200);});
  expect(ui.node.textContent).toContain('项目环境已创建');
  expect(ui.node.textContent).not.toContain('让所选检查项使用此环境');
  await ui.click('创建其他环境');
  expect(ui.label('本机项目文件夹').querySelector('input')?.value).toBe('');
});
