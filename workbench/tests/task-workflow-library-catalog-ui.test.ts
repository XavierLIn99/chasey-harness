import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WorkflowLibraryPage } from '../src/tasks/WorkflowLibraryPage';
import type { WorkflowRequest } from '../src/tasks/WorkflowSources';
import type { CatalogItem, WorkflowEntry, WorkflowVersion } from '../src/tasks/workflow-library';

it('opens the tool catalog, edits a reusable template and reviews its saved version from the same library', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  const tool: WorkflowVersion = {version:1,kind:'tool',title:'提取能量',purpose:'',steps:['读取输出'],checks:[],evidence:[],
    createdAt:'2026-12-03T10:00:00Z',note:'',status:'verified'};
  const flow: WorkflowVersion = {...tool,kind:'workflow',title:'结构优化验收',steps:['收集能量'],
    stepTools:[[{entryId:'tool',version:1,title:tool.title}]]};
  const entries: WorkflowEntry[] = [{id:'flow',versions:[flow]},{id:'tool',versions:[tool]}];
  const writes: string[] = [];
  const request: WorkflowRequest = async <T>(path:string, body?:unknown) => {
    if (path === 'v1/workflows/state') return {workflows:entries} as T;
    if (path === 'v1/workflows/catalog-save') {
      const op = body as {id:string; expectedVersion:number; draft:CatalogItem};
      expect(op).toMatchObject({id:'flow',expectedVersion:1,draft:{stepTools:flow.stepTools}});
      writes.push(path);
      const next={...flow, ...op.draft, version:2,status:'draft' as const};
      entries[0].versions.push(next);
      return {...next,id:'flow'} as T;
    }
    throw Error('Unexpected ' + path);
  };
  const host=document.createElement('div');
  document.body.append(host);
  const root=createRoot(host);
  const click=async (name:string) => {
    const button=[...host.querySelectorAll('button')].find(el=>el.textContent?.trim()===name);
    expect(button,name).toBeDefined();
    await act(async()=>button!.click());
  };
  try {
    await act(async()=>root.render(createElement(WorkflowLibraryPage,{request,tasks:[],onCreatePlan:async()=>{},initialKind:'tool'})));
    expect(host.querySelector('.catalog-entry summary strong')?.textContent).toBe(tool.title);
    expect(host.querySelector('.wf-tabs [aria-pressed=true]')?.textContent).toBe('基础工具');
    await click('工作流模板');
    expect(host.querySelector('.catalog-entry summary strong')?.textContent).toBe(flow.title);
    await click('修订工作流');
    await click('保存新版本');
    expect(writes).toEqual(['v1/workflows/catalog-save']);
    expect(host.querySelector('.catalog-entry summary small')?.textContent).toContain('v2');
    await click('版本与复核');
    const versions=host.querySelector<HTMLSelectElement>('.wf-card select')!;
    expect([...versions.options].map(option=>option.value)).toEqual(['2','1']);
    await act(async()=>{versions.value='1'; versions.dispatchEvent(new Event('change',{bubbles:true}));});
    expect(host.querySelector('a[download]')?.getAttribute('href')).toContain('/versions/flow/1/');
    expect(host.textContent).toContain('制作执行方案');
    expect(host.querySelector('summary')?.textContent).toContain('来源依据');
    await click('全部条目');
    expect(host.querySelector('.catalog-entry summary strong')?.textContent).toBe(flow.title);
  } finally {await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
