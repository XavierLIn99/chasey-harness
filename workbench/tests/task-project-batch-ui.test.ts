import {act,createElement} from 'react';
import {createRoot} from 'react-dom/client';
import {expect,it,vi} from 'vitest';
import {ResearchProject} from '../src/tasks/ResearchProject';
import {createInitialWorkspace} from '../src/tasks/model';
import type {Operation} from '../src/tasks/types';

it('keeps the unconfirmed task and its request ID when a batch loses the response', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
  const node=document.createElement('div'), root=createRoot(node);
  const w=createInitialWorkspace();
  const project=w.tasks[0], id=crypto.randomUUID();
  w.projectTaskTypes=[{id,projectId:project.id,name:'结构优化'}];
  let lost=true;
  const calls:Extract<Operation,{type:'createProjectTask'}>[]=[];
  async function commit(op:Operation) {
    if(op.type!=='createProjectTask') throw Error('unexpected operation');
    calls.push(op);
    if(op.title==='B' && lost) {lost=false;throw Error('连接中断');}
  }
  const find=(label:string)=>[...node.querySelectorAll('button')].find(el=>el.textContent===label || el.getAttribute('aria-label')===label)!;
  try{
    await act(async()=>root.render(createElement(ResearchProject,{project,workspace:w,request:vi.fn(),commit,onSelect:vi.fn(),onManage:vi.fn(),selectedId:null,onLibrary:vi.fn(),onResources:vi.fn(),filter:'all',projectIds:new Set([project.id])})));
    await act(async()=>find('添加任务到结构优化').click());
    const area=node.querySelector('textarea')!;
    await act(async()=>{
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(area,'A\nB');
      area.dispatchEvent(new Event('input',{bubbles:true}));
    });
    const submit=()=>act(async()=>{node.querySelector('form')!.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
    await submit();
    expect(area.value).toBe('B');
    expect(node.textContent).toContain('连接中断');
    await submit();
    expect(calls.map(t=>t.title)).toEqual(['A','B','B']);
    expect(calls[1].id).toBe(calls[2].id);
    expect(calls[2]).toMatchObject({projectId:project.id,typeId:id,expectedWorkflow:null});
    expect(node.querySelector('form')).toBeNull();
  }finally{await act(async()=>root.unmount());vi.unstubAllGlobals();}
});
