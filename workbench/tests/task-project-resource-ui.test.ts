import {act,createElement,type ComponentProps} from 'react';
import {createRoot} from 'react-dom/client';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {JobTracking} from '../src/tasks/JobTracking';
import {ProjectResources} from '../src/tasks/ProjectResources';
import {createInitialWorkspace, mutateWorkspace} from '../src/tasks/model';
import type {ClusterRow} from '../src/tasks/clusters';
import type {JobRef} from '../src/tasks/types';

let clean:()=>Promise<void>;
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);localStorage.clear();});
afterEach(async()=>{await clean?.();localStorage.clear();vi.unstubAllGlobals();});
async function show(child:ReturnType<typeof createElement>) {
  const target=document.createElement('div');document.body.appendChild(target);const root=createRoot(target);
  clean=async()=>{await act(async()=>root.unmount());target.remove();};
  await act(async()=>root.render(child));
  return target;
}
const sampleTime='2026-12-01T01:00:00', oldTime='2026-10-05T01:00:00';

it('shows only the chosen project’s metrics and opens its exact storage, host and tracking context',async()=>{
  let w=createInitialWorkspace(); const root=w.tasks[0], target=w.tasks[1];
  w=mutateWorkspace(w,{type:'editProjectResource',projectId:root.id,action:'add',resource:{kind:'directory',host:'local',path:'/project/one'}});
  w=mutateWorkspace(w,{type:'linkJob',host:'remote',jobId:'8',submittedAt:sampleTime,taskId:target.id});
  const row:ClusterRow={id:'remote',observation:{scheduler:'Slurm',connected:true,checkedAt:new Date().toISOString(),vasp:'binary',
    capacity:[{name:'normal',unit:'CPU',total:100,idle:22}],jobs:{total:2,sample:[{id:'8',state:'RUNNING',submittedAt:sampleTime,calculation:{software:'VASP',basis:'output',type:'go',energy:-120}},
      {id:'9',state:'COMPLETED',calculation:{software:'VASP',basis:'output',type:'go',energy:-999}}]}}};
  const request=vi.fn(async()=>({rows:[row]})) as unknown as ComponentProps<typeof ProjectResources>['request'];
  const onFolder=vi.fn(),onTracking=vi.fn(),onCluster=vi.fn();
  const ui=await show(createElement(ProjectResources,{workspace:w,project:w.tasks[0],request,commit:vi.fn(),onFolder,onTracking,onCluster}));
  expect(ui.textContent).toContain('E0 -120 eV');
  expect(ui.textContent).not.toContain('-999');
  expect(ui.textContent).toContain('空闲 22');
  expect(ui.textContent).not.toContain('我的作业');
  for (const label of ['/project/one','remote','打开追踪']) {
    const button=Array.from(ui.querySelectorAll('button')).find(item=>item.textContent===label)!;
    await act(async()=>button.click());
  }
  expect(onFolder).toHaveBeenCalledWith({host:'local',path:'/project/one'});
  expect(onCluster).toHaveBeenCalledWith('remote');
  expect(onTracking).toHaveBeenCalledWith('remote',root.id,expect.objectContaining({jobId:'8',submittedAt:sampleTime}));
});

it('opens a retained job instance on a removed host without displaying another submission with the same number',async()=>{
  let w=createInitialWorkspace(); const root=w.tasks[0];
  const ref:JobRef={host:'retired',jobId:'21',submittedAt:oldTime};
  w=mutateWorkspace(w,{type:'linkJob',...ref,taskId:root.id,name:'历史作业甲'});
  w=mutateWorkspace(w,{type:'linkJob',...ref,submittedAt:sampleTime,taskId:root.id,name:'另一次提交'});
  localStorage.setItem('chasey.tracking.collapsedHosts.v1',JSON.stringify(['retired']));
  const ui=await show(createElement(JobTracking,{workspace:w,rows:[],initialHost:ref.host,initialProject:root.id,initialJob:ref,
    checking:[],check:vi.fn(),linkJob:vi.fn(),saveTracking:vi.fn(),checkDraft:vi.fn()}));
  expect(ui.querySelector('tbody')?.textContent).toContain('历史作业甲');
  expect(ui.querySelector('tbody')?.textContent).not.toContain('另一次提交');
  expect(ui.querySelector<HTMLElement>('#tracking-jobs-retired')?.hidden).toBe(false);
  expect(ui.textContent).toContain('历史关联');
});
