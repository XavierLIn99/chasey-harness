// @vitest-environment node
import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workflowLibrary } from '../task-server/workflow-library';
import { createInitialWorkspace, instantiateWorkflow, mutateWorkspace, validateWorkspace } from '../src/tasks/model';
import type { CatalogItem, WorkflowEntry } from '../src/tasks/workflow-library';

it('pins several tools to each reusable step, keeps evidence with its version, and creates independent task branches on retry or revision', async () => {
  const dir=await mkdtemp(join(tmpdir(),'chasey-canvas-library-'));
  try {
    const library=workflowLibrary(dir,dir);
    const create=(draft:unknown, extras:Record<string,unknown>={}) =>
      library.handle('catalog-save',{expectedVersion:0,draft,...extras}) as Promise<CatalogItem>;
    const toolDraft={kind:'tool',title:'检查结构',purpose:'核对结构',steps:['打开结构'],checks:[]};
    const requestId=crypto.randomUUID();
    const first=await create(toolDraft,{requestId});
    expect(await create(toolDraft,{requestId})).toEqual(first);
    const second=await create({...toolDraft,title:'导出 CIF'});
    const ref=(v:CatalogItem)=>({entryId:v.id,title:v.title,version:v.version});
    const draft={kind:'workflow',title:'结构检查',purpose:'',steps:['读取结构','核对坐标'],checks:['目视确认'],stepTools:[[ref(first),ref(second)],[ref(first)]]};
    const flow=await create(draft);
    await expect(create({...draft,stepTools:[[ref(first),ref(first)],[]]})).rejects.toThrow('重复');
    await expect(create({...draft,stepTools:[[{...ref(flow)}],[]]})).rejects.toThrow('工具版本无效');
    await expect(create({...draft,stepTools:[]})).rejects.toThrow('逐项对应');

    const evidence=[{source:'literature',title:'自建示例',locator:'doc-1',excerpt:'示例依据'}];
    const old=await library.handle('save',{expectedVersion:0,status:'verified',draft:{...toolDraft,evidence}}) as WorkflowEntry;
    const revised=await create({...toolDraft,title:'修订工具'},{id:old.id,expectedVersion:1});
    expect(revised.version).toBe(2);
    expect((await library.state()).workflows.find(entry=>entry.id===old.id)?.versions[1].evidence).toEqual(evidence);
    expect(JSON.stringify(await library.catalog())).not.toContain('示例依据');
    expect((await library.getVersion(first.id,1)).steps).toEqual(['打开结构']);
    await create({...toolDraft,title:'工具新版'},{id:first.id,expectedVersion:1});
    const flowV2=await create({...draft,steps:['修改的流程步骤','最后核对']},{id:flow.id,expectedVersion:1});
    const workspace=createInitialWorkspace(), parent=workspace.tasks[0], rootA=crypto.randomUUID(), rootB=crypto.randomUUID();
    expect(() => instantiateWorkflow(workspace,parent.id,rootA,flow,new Set([parent.id]))).toThrow('仍在运行');
    const applied=instantiateWorkflow(workspace,parent.id,rootA,await library.getVersion(flow.id,1));
    expect(instantiateWorkflow(applied,parent.id,rootA,flow)).toBe(applied);
    const branch=applied.tasks.find(task=>task.id===rootA)!;
    expect(branch.librarySource).toEqual(ref(flow));
    const children=applied.tasks.filter(task=>task.parentId===rootA);
    expect(children.map(t=>t.title)).toEqual(draft.steps);
    expect(children.map(t=>t.tools)).toEqual(draft.stepTools);
    expect(applied.dependencies).toContainEqual({id:expect.any(String),source:children[0].id,target:children[1].id});
    const changed=mutateWorkspace(applied,{type:'updateTask',id:children[0].id,patch:{title:'项目 A 的修改'}});
    const next=instantiateWorkflow(changed,parent.id,rootB,flowV2);
    expect(next.tasks.filter(t=>t.parentId===rootB)[0].title).toBe('修改的流程步骤');
    expect(next.tasks.find(t=>t.id===children[0].id)?.title).toBe('项目 A 的修改');
    expect((await library.getVersion(flow.id,1)).steps).toEqual(draft.steps);
    expect(validateWorkspace(JSON.parse(JSON.stringify(next)))).toEqual(next);
  } finally { await rm(dir,{force:true,recursive:true}); }
});
