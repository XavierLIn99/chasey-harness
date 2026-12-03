import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ExecutionPlans, type ExecutionCatalog } from '../src/tasks/ExecutionPlans';
import type { ExecutionPlanRun } from '../task-server/execution-plan-runs';
import type { PlanAction, ScriptVersion } from '../src/tasks/execution-plans';
import type { Task } from '../src/tasks/types';
import type { WorkflowRequest } from '../src/tasks/WorkflowSources';

const task:Task={id:'task-1',title:'测试任务',parentId:null,updatedAt:'',createdAt:'',position:{x:0,y:0},collapsed:false,
  description:'',notes:'',status:'todo'};
const old:ScriptVersion={version:1,title:'旧脚本',description:'',filename:'read.py',script:'print(1)\r\n',runner:'python',
  sha256:'1'.repeat(64),createdAt:new Date(0).toISOString(),note:'',basisTasks:[]};
const newer={...old,version:2,title:'新版',script:'print(2)\n'};
const original:ExecutionCatalog={plans:[{id:'original',scope:'special',versions:[old,newer]}],bindings:[{planId:'original',version:1,task}],
  runs:[],directories:[]};
async function render(request: WorkflowRequest, canUseCodex = false){
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  const host=document.createElement('div');
  document.body.appendChild(host);
  const root=createRoot(host);
  await act(async()=>root.render(createElement(ExecutionPlans,{request,canUseCodex,tasks:[task],initialTaskId:task.id,close:()=>{}})));
  const button=(text:string)=>{
    const target=[...host.querySelectorAll('button')].find(b=>b.textContent?.trim()===text);
    expect(target,text).toBeDefined();return target!;
  };
  return {host,click:(s:string)=>act(async()=>{button(s).click();}),remove:async()=>{
    await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();
  }};
}
it('opens the immutable version actually assigned to this task and reuses its run token after a lost reply',async()=>{
  const attempts:{id:string;taskId:string;ref:{planId:string;version:number}}[]=[];
  const request:WorkflowRequest=async <T>(path:string,body?:unknown)=>{
    if(!path.endsWith('/run'))return original as T;
    const action=body as typeof attempts[number];attempts.push(action);
    if(attempts.length===1)throw Error('测试连接中断');
    const record:ExecutionPlanRun={id:action.id,taskId:task.id,taskTitle:task.title,planId:'original',version:1,
      sha256:old.sha256,runner:'python',filename:old.filename,cwd:'/tmp/test',requestedCwd:null,startedAt:old.createdAt,
      status:'succeeded',output:'1',exitCode:0};
    return record as T;
  };
  const ui=await render(request);
  try{
    expect(ui.host.querySelector('h2')?.textContent).toBe('旧脚本');
    expect(ui.host.textContent).not.toContain('改进此版本');
    await ui.click('运行此版脚本');
    expect(ui.host.querySelector('[role=alert]')?.textContent).toContain('测试连接中断');
    await ui.click('运行此版脚本');
    expect(attempts).toHaveLength(2);expect(attempts[0]).toEqual(attempts[1]);
    expect(attempts[0]).toMatchObject({taskId:task.id,ref:{planId:'original',version:1}});
    expect(ui.host.textContent).toContain('v1 已在 1 个任务中成功运行 1 次');
  }finally{await ui.remove();}
});
it('forks a pinned old version without changing the imported script bytes or the original binding',async()=>{
  const actions:PlanAction[]=[];
  const request:WorkflowRequest=async <T>(_path:string,body?:unknown)=>{
    if(!body)return original as T;
    const action=body as Extract<PlanAction,{action:'fork'}>;actions.push(action);
    return {...original,plans:[...original.plans,{id:action.requestId,scope:'special',parent:action.from,versions:[old]}]} as T;
  };
  const ui=await render(request);
  try{
    await ui.click('派生特殊方案');
    await ui.click('保存方案');
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({action:'fork',from:{planId:'original',version:1},draft:{script:'print(1)\r\n',basisTaskIds:[task.id]}});
    expect(ui.host.textContent).toContain('来源方案　旧脚本');
    expect(ui.host.textContent).toContain('先选择画布上的任务，将它固定到此版脚本');
  }finally{await ui.remove();}
});

it.each([false,true])('only offers direct Codex script advice after personal selection (%s)',async canUseCodex=>{
  const request=vi.fn(async()=>original);
  const ui=await render(request as WorkflowRequest,canUseCodex);
  try {
    await ui.click('派生特殊方案');
    expect(ui.host.querySelector('textarea.exec-code')).not.toBeNull();
    const label=[...ui.host.querySelectorAll('summary')].some(el=>el.textContent==='根据任务请 Codex 建议改进');
    expect(label).toBe(canUseCodex);
    expect(request.mock.calls.flat().some(arg=>String(arg).includes('advice/suggest'))).toBe(false);
  } finally { await ui.remove(); }
});
