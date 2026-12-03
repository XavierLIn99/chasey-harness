import {expect,it} from 'vitest';
import {createInitialWorkspace, mutateWorkspace, validateWorkspace} from '../src/tasks/model';
import {projectJobs} from '../src/tasks/project-resources';
import type {ClusterRow} from '../src/tasks/clusters';

it('round trips multiple project directories on different hosts and keeps unbinding separate from shared entries',()=>{
  const initial=createInitialWorkspace(), id=initial.tasks[0].id;
  const secondary=mutateWorkspace(initial,{type:'addTask',title:'第二课题'});
  const other=secondary.tasks.at(-1)!.id;
  const binding=(w:typeof initial,projectId:string,host:string,path:string,action:'add'|'remove'='add')=>
    mutateWorkspace(w,{type:'editProjectResource',projectId,action,resource:{kind:'directory',host,path}});
  let w=binding(secondary,id,'remote','/work/A/');
  w=binding(w,id,'remote','/work/x/../A');
  w=binding(w,id,'local','/work/A');w=binding(w,other,'remote','/work/A');
  w=mutateWorkspace(w,{type:'editProjectResource',projectId:id,action:'add',resource:{kind:'host',host:'remote'}});
  const reloaded=validateWorkspace(JSON.parse(JSON.stringify(w)));
  expect(reloaded.tasks[0].projectResources).toEqual({hosts:['remote'],directories:[{host:'remote',path:'/work/A'},{host:'local',path:'/work/A'}]});
  expect(()=>binding(w,w.tasks[1].id,'remote','/work/mistake')).toThrow('总任务');
  expect(()=>mutateWorkspace(w,{type:'moveTask',id,parentId:other})).toThrow('绑定');
  expect(()=>binding(w,id,'remote','relative')).toThrow();
  w=binding(w,id,'remote','/work/A','remove');
  expect(w.tasks.find(t=>t.id===other)?.projectResources?.directories).toHaveLength(1);
  expect(w.tasks[0].projectResources?.directories).toEqual([{host:'local',path:'/work/A'}]);
  expect(initial.tasks[0].projectResources).toBeUndefined();
});

it('scopes job readings to the task subtree, host and submission time, including jobs absent from the latest sample',()=>{
  let w=createInitialWorkspace();
  const root=w.tasks[0], nested=w.tasks[2];
  w=mutateWorkspace(w,{type:'addTask',title:'其他课题'});
  const other=w.tasks.at(-1)!;
  const time1='2026-10-10T10:11:12',time2='2026-11-10T10:11:12';
  w=mutateWorkspace(w,{type:'linkJob',taskId:nested.id,host:'A',jobId:'7',submittedAt:time1});
  w=mutateWorkspace(w,{type:'linkJob',taskId:other.id,host:'A',jobId:'7',submittedAt:time2});
  w=mutateWorkspace(w,{type:'linkJob',taskId:root.id,host:'B',jobId:'7',submittedAt:time2});
  const row:ClusterRow={id:'A',observation:{checkedAt:new Date().toISOString(),connected:true,scheduler:'Slurm',vasp:'binary',
    jobs:{total:1,sample:[{id:'7',state:'RUNNING',submittedAt:time2,directory:'/other'}]}}};
  const first=projectJobs(w,root.id,[row]);
  expect(first).toHaveLength(2);
  expect(first.map(j=>[j.link.taskId,j.job])).toEqual([[nested.id,undefined],[root.id,undefined]]);
  const second=projectJobs(w,other.id,[row]);
  expect(second[0].job?.directory).toBe('/other');
});
