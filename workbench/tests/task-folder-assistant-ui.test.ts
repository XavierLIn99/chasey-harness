import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { FolderTools, type FolderAssistant } from '../src/tasks/FolderTools';
import type { FolderAdviceState } from '../src/tasks/storage';

const tree = 'project/\n  result.dat';
async function display(assistant: FolderAssistant) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const previous = {assistant:'旧助手',tree,text:'此前已保存的建议',savedAt:'2026-12-03T12:00:00Z'};
  const request = vi.fn(async (_path: string, _body?: unknown): Promise<FolderAdviceState> => ({advice:previous,running:false}));
  await act(async () => root.render(createElement(FolderTools, {
    host:'local', api:'storage/local', listing:{path:'/project',savedAt:'',truncated:false,entries:[]}, saved:[],
    tree, reading:false, onPlan:()=>{}, assistant, request:request as <T>(path:string, body?:unknown)=>Promise<T>,
  })));
  const button = (text:string) => [...host.querySelectorAll('button')].find(b=>b.textContent===text);
  return {host,request,button,close:async()=>{ await act(async()=>root.unmount()); host.remove(); vi.unstubAllGlobals(); }};
}
it('keeps saved folder advice readable with no configured assistant and never calls a model',async()=>{
  const ui=await display({id:'none',name:'未选择',state:'unknown'});
  try {
    expect(ui.host.textContent).toContain('此前已保存的建议');
    expect(ui.host.textContent).toContain('选择自己的助手');
    expect(ui.host.querySelector('button')).toBeNull();
    expect(ui.request.mock.calls).toEqual([['storage/local/advice?path=%2Fproject']]);
  } finally { await ui.close(); }
});
it('only copies a request and saves pasted text for a custom assistant, even when its display name is Codex',async()=>{
  const ui=await display({id:'custom',name:'Codex',state:'unknown'});
  vi.stubGlobal('navigator',{ clipboard:{writeText:vi.fn().mockResolvedValue(undefined)} });
  try {
    expect(ui.button('用 Codex 生成建议')).toBeUndefined();
    await act(async()=>{ui.button('复制给 Codex')!.click();});
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining(tree));
    expect(ui.request.mock.calls).toHaveLength(1);
    const textarea=ui.host.querySelector('textarea[aria-label="助手回复"]')!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(textarea,'已核对目录');
      textarea.dispatchEvent(new Event('input',{bubbles:true}));
    });
    await act(async()=>{ui.button('保存建议')!.click();});
    expect(ui.request.mock.calls.at(-1)?.[1]).toEqual({assistant:'Codex',tree,text:'已核对目录'});
  } finally { await ui.close(); }
});
