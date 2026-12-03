import { act, createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToolInstallAssistant } from '../src/tasks/ToolInstallAssistant';
import type { AssistantChoiceId } from '../src/tasks/assistant-choice';
import type { ToolDownload, ToolInstallAdvice, ToolInstallQuery, ToolInstallReport } from '../src/tasks/tool-install';

const base = 'v1/tool-install/';
let cleanup: (() => Promise<void>) | undefined;
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); sessionStorage.clear(); });
afterEach(async () => { await cleanup?.(); cleanup = undefined; vi.useRealTimers(); vi.unstubAllGlobals(); });

const installed = [{ id:'inside', name:'结构分析', kind:'python', module:'sklearn', path:'/calc/bin/python' },
  { id:'viewer', name:'自定义查看器', kind:'app', path:'/tools/View.app' }];
const artifact = { fileName:'VESTA.dmg', label:'Mac', url:'https://example.org/files/VESTA.dmg', bytes:4096 };
const facts: ToolInstallReport = { id:'check-1', name:'VESTA', tool:'vesta', platform:'darwin', arch:'arm64', checkedAt:'2026-12-03T01:00:00.000Z',
  installed:{status:'found',version:'3.4',message:'查到本机应用。'},
  release:{ version:'3.5',source:'示例发布页',page:'https://example.org/releases',artifact }, comparison:'可更新' };
const run: ToolDownload = { id:'dl-1',status:'running',received:0,total:4096,path:'/目录/VESTA.dmg' };
function service() {
  let lookup = facts, progress = run;
  let inspect = async (input: ToolInstallQuery): Promise<ToolInstallReport> => ({...lookup, tool:input.tool});
  let advice = async (): Promise<ToolInstallAdvice> => ({mode:'generated',text:'请核对适合本机的安装包。'});
  const request = vi.fn(async (url:string, input?: unknown) => {
    if (url === 'v1/personal-checks') return { items:installed };
    if (url === base+'inspect') return inspect(input as ToolInstallQuery);
    if (url === base+'advice') return advice();
    if (url === base+'download') return run;
    if (url === base+'downloads/dl-1') return progress;
    throw Error('意外请求 ' + url);
  });
  return {request, setInspect:(fn:typeof inspect)=>inspect=fn, setLookup:(r:ToolInstallReport)=>lookup=r, setRun:(r:ToolDownload)=>progress=r, setAdvice:(f:typeof advice)=>advice=f};
}
async function mount(server: ReturnType<typeof service>, assistant: AssistantChoiceId = 'codex', onConfigureAssistant?: () => void) {
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  async function setAssistant(id: AssistantChoiceId, name?: string) {
    await act(async () => root.render(createElement(ToolInstallAssistant, {
      request:server.request as ComponentProps<typeof ToolInstallAssistant>['request'], assistant:id, assistantName:name, onConfigureAssistant,
    })));
  }
  await setAssistant(assistant);
  cleanup = async () => { await act(async () => root.unmount()); container.remove(); };
  function button(name:string) {
    const result = [...container.querySelectorAll('button')].find(b => b.textContent === name);
    if (!result) throw Error('找不到按钮 ' + name);
    return result;
  }
  async function click(name:string) { await act(async () => button(name).click()); }
  function control<T extends HTMLElement>(text:string) {
    const label = [...container.querySelectorAll('label')].find(element => element.firstChild?.textContent === text);
    if (!label?.control) throw Error('找不到字段 ' + text);
    return label.control as T;
  }
  async function fill(text:string, value:string) {
    const input = control<HTMLInputElement>(text);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles:true }));
    });
  }
  async function select(text:string,value:string) {
    const select = control<HTMLSelectElement>(text);
    await act(async () => { select.value=value; select.dispatchEvent(new Event('change', { bubbles:true })); });
  }
  return { container, click, control, fill, select, button, setAssistant };
}
it('loads choices only when opened, checks the selected channel and displays verified facts while AI is still working', async () => {
  let finish!: (reply:ToolInstallAdvice) => void;
  const server=service(); server.setAdvice(() => new Promise(resolve => { finish=resolve; }));
  const ui=await mount(server);
  expect(server.request).not.toHaveBeenCalled();
  await ui.click('AI 安装助手');
  expect(server.request.mock.calls.map(([url])=>url)).toEqual(['v1/personal-checks']);
  expect(ui.control<HTMLSelectElement>('版本渠道').value).toBe('stable');
  await ui.select('版本渠道','development'); await ui.click('检查版本与安装包');
  expect(server.request).toHaveBeenCalledWith(base+'inspect',{tool:'vesta',channel:'development'});
  expect(server.request).toHaveBeenCalledWith(base+'advice',{reportId:'check-1',assistant:'codex'});
  expect(ui.container.textContent).toContain('3.4'); expect(ui.container.textContent).toContain('3.5');
  expect(ui.container.querySelector('a[href="'+artifact.url+'"]')?.textContent).toBe('自行下载安装包');
  expect(ui.container.querySelectorAll('a')).toHaveLength(2);
  expect(server.request.mock.calls.some(([url])=>url===base+'download')).toBe(false);
  expect(ui.container.textContent).toContain('正在整理安装建议');
  await act(async()=>finish({mode:'generated',text:'已比较。'}));
  expect(ui.container.textContent).toContain('已比较。');
});
it('lets a personal import name map to a different release, handles custom apps and provides a labelled external-assistant handoff', async()=>{
  const server=service(); server.setAdvice(async()=>({mode:'handoff',text:'请查看软件包报告。'}));
  server.setLookup({...facts,release:{source:'PyPI',page:'https://pypi.org/project/scikit-learn/'}});
  const ui=await mount(server,'claude');
  await ui.click('AI 安装助手');
  await ui.select('要检查的工具','saved-inside');
  expect(ui.control<HTMLInputElement>('PyPI 发行包名').value).toBe('sklearn');
  await ui.fill('PyPI 发行包名','scikit-learn'); await ui.click('检查版本与安装包');
  expect(server.request).toHaveBeenCalledWith(base+'inspect',{tool:'pypi',checkId:'inside',distribution:'scikit-learn'});
  expect(ui.container.textContent).toContain('交给 Claude Code 继续');
  expect(ui.container.textContent).not.toContain('自行下载安装包');
  expect(ui.container.textContent).not.toContain('帮我下载到这里');
  await ui.select('要检查的工具','saved-viewer'); await ui.click('检查版本与安装包');
  expect(server.request).toHaveBeenCalledWith(base+'inspect',{tool:'other',checkId:'viewer'});
});
it('starts a download only with an explicit folder, follows progress independently of AI and resumes a running transfer after remount', async()=>{
  vi.useFakeTimers();
  const server=service(); server.setAdvice(async()=>{ throw Error('本机 AI 暂时未连接。'); });
  const ui=await mount(server);
  await ui.click('AI 安装助手'); await ui.click('检查版本与安装包');
  expect(ui.container.textContent).toContain('本机 AI 暂时未连接');
  expect(ui.button('帮我下载到这里').disabled).toBe(true);
  await ui.fill('保存安装包的文件夹','/目录'); await ui.click('帮我下载到这里');
  expect(server.request).toHaveBeenCalledWith(base+'download',{reportId:'check-1',directory:'/目录'});
  expect(ui.container.textContent).toContain('正在下载');
  await cleanup!(); const restored=await mount(server); await restored.click('AI 安装助手');
  expect(restored.container.textContent).toContain('正在下载');
  server.setRun({...run,status:'succeeded',received:4096});
  await act(async()=>{ await vi.advanceTimersByTimeAsync(1000); });
  expect(restored.container.textContent).toContain('安装包已保存');
  expect(restored.container.textContent).toContain(run.path);
  expect(server.request.mock.calls.filter(([url])=>url===base+'download')).toHaveLength(1);
});
it('retries unavailable AI independently of inspection and shows direct links only for HTTPS', async()=>{
  const server=service(); server.setLookup({...facts,release:{source:'测试',page:'javascript:alert(1)',artifact:{...artifact,url:'http://example.org/unverified'}}});
  server.setAdvice(async()=>{throw Error('请先登录助手。');});
  const ui=await mount(server); await ui.click('AI 安装助手'); await ui.click('检查版本与安装包');
  expect(ui.container.querySelectorAll('a')).toHaveLength(0);
  expect(ui.container.textContent).not.toContain('帮我下载到这里');
  server.setAdvice(async()=>({mode:'generated',text:'请先打开项目设置。'}));
  await ui.click('重新获取 AI 建议');
  expect(ui.container.textContent).toContain('请先打开项目设置。');
  expect(server.request.mock.calls.filter(([url])=>url===base+'inspect')).toHaveLength(1);
});

it('keeps checks, direct downloads and setup accessible without choosing any assistant', async () => {
  const server = service(), configure = vi.fn();
  const ui = await mount(server, 'none', configure);
  await ui.click('AI 安装助手');
  await ui.click('选择本机助手');
  expect(configure).toHaveBeenCalledTimes(1);
  await ui.click('检查版本与安装包');
  expect(ui.container.textContent).toContain('官方版本');
  expect(ui.container.textContent).not.toContain('Codex');
  expect(ui.container.querySelector('a[href="' + artifact.url + '"]')).not.toBeNull();
  await ui.fill('保存安装包的文件夹', '/用户的安装包');
  await ui.click('帮我下载到这里');
  expect(server.request).toHaveBeenCalledWith(base + 'download', {reportId:facts.id, directory:'/用户的安装包'});
  expect(server.request.mock.calls.some(([url]) => url === base + 'advice')).toBe(false);
});

it('discards pending replies after switching and hands a custom assistant the report only on explicit copy', async () => {
  const server = service();
  let finish!: (reply:ToolInstallAdvice) => void;
  server.setAdvice(() => new Promise(resolve => { finish = resolve; }));
  const ui = await mount(server, 'claude');
  await ui.click('AI 安装助手'); await ui.click('检查版本与安装包');
  await ui.setAssistant('custom', '我的材料助手');
  await act(async () => finish({mode:'generated', text:'过期的 Claude 回复'}));
  expect(ui.container.textContent).not.toContain('过期的 Claude 回复');
  expect(ui.container.textContent).toContain('官方版本');
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  server.setAdvice(async () => ({mode:'handoff',text:'公开版本记录'}));
  await ui.click('准备给 我的材料助手 的检查结果');
  expect(server.request).toHaveBeenCalledWith(base + 'advice', {reportId:facts.id,assistant:'custom'});
  expect(ui.container.textContent).toContain('交给 我的材料助手 继续');
  expect(writeText).not.toHaveBeenCalled();
  await ui.click('复制给 我的材料助手');
  expect(writeText).toHaveBeenCalledWith('公开版本记录');
  await ui.setAssistant('none');
  expect(ui.container.textContent).not.toContain('交给 我的材料助手');
  expect(ui.container.textContent).toContain('选择本机助手');
});

it('does not send an in-flight version check to an assistant selected afterwards', async () => {
  const server = service();
  let finish!: (r: ToolInstallReport) => void;
  server.setInspect(() => new Promise(resolve => { finish = resolve; }));
  const ui = await mount(server, 'claude');
  await ui.click('AI 安装助手'); await ui.click('检查版本与安装包');
  await ui.setAssistant('codex');
  await act(async () => finish(facts));
  expect(ui.container.textContent).toContain('官方版本');
  expect(server.request.mock.calls.some(([url]) => url === base + 'advice')).toBe(false);
  await ui.click('请 Codex 提供建议');
  expect(server.request).toHaveBeenCalledWith(base + 'advice', {reportId:facts.id,assistant:'codex'});
});
