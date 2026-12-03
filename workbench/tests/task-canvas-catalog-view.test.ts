import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { it, expect, vi } from 'vitest';
import { TaskWorkflowPicker } from '../src/tasks/CanvasCatalog';
import { createInitialWorkspace } from '../src/tasks/model';
import type { CatalogItem } from '../src/tasks/workflow-library';
import type { WorkflowRequest } from '../src/tasks/WorkflowSources';

it('opens the workflow and then its pinned tool on demand, preserving the downloadable guide and caching a local reopen', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  const host=document.createElement('div'), root=createRoot(host);
  const tool={entryId:crypto.randomUUID(),version:2,title:'结构读取工具'};
  const flow={entryId:crypto.randomUUID(),version:1,title:'结构检查流程'};
  const task={...createInitialWorkspace().tasks[0],librarySource:flow};
  const base={version:1,status:'draft',note:'',createdAt:new Date().toISOString(),purpose:'',checks:[]};
  const flowData:CatalogItem={...base,id:flow.entryId,version:flow.version,kind:'workflow',title:flow.title,steps:['读取结构'],stepTools:[[tool]]};
  const toolData:CatalogItem={...base,id:tool.entryId,version:tool.version,kind:'tool',title:tool.title,steps:['读取第 2 帧并检查坐标']};
  const calls:string[]=[];
  const route=(id:string,version:number)=>'v1/workflows/versions/'+id+'/'+version;
  const request:WorkflowRequest=async <T>(path:string)=>{
    calls.push(path);
    if(path===route(flow.entryId,1))return flowData as T;
    if(path===route(tool.entryId,2))return toolData as T;
    throw new Error('意外读取 '+path);
  };
  const toggle=(node:HTMLDetailsElement,open:boolean)=>act(async()=>{
    node.open=open;
    node.dispatchEvent(new Event('toggle'));
  });
  try {
    await act(async()=>root.render(createElement(TaskWorkflowPicker,{task,request,onApplied:()=>{}})));
    expect(calls).toEqual([]);
    const parent=host.querySelector<HTMLDetailsElement>('details.canvas-source-ref')!;
    await toggle(parent,true);
    expect(calls).toEqual([route(flow.entryId,1)]);
    const child=parent.querySelector<HTMLDetailsElement>('details.canvas-source-ref')!;
    expect(child.querySelector('summary')?.textContent).toContain('v2');
    await toggle(child,true);
    expect(child.textContent).toContain('读取第 2 帧并检查坐标');
    expect(child.querySelector('a')?.getAttribute('href')).toBe('/api/'+route(tool.entryId,2)+'/guide.md');
    await toggle(child,false);
    await toggle(child,true);
    expect(calls).toEqual([route(flow.entryId,1),route(tool.entryId,2)]);
  } finally {await act(async()=>root.unmount());vi.unstubAllGlobals();}
});
