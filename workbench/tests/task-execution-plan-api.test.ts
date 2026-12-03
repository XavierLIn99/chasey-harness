// @vitest-environment node
import { expect, it } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createTaskServer } from '../task-server/server';
import type { ExecutionPlanRun } from '../task-server/execution-plan-runs';
import type { PlanCatalog } from '../src/tasks/execution-plans';
import type { Workspace } from '../src/tasks/types';

it('runs the pinned VASP script in the registered calculation directory and previews only the selected tasks for revision', async()=>{
  const root=await mkdtemp(join(tmpdir(),'chasey-script-http-'));
  const app=await createTaskServer({dataDir:join(root,'data'),codexPath:'/usr/bin/false'});
  try {
    await new Promise<void>((ok,no)=>{app.server.once('error',no);app.server.listen(0,'127.0.0.1',ok);});
    const origin='http://127.0.0.1:'+ (app.server.address() as {port:number}).port + '/api/';
    const post=(path:string,body:unknown)=>fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json','X-Chasey-Client':'task-canvas'},body:JSON.stringify(body)});
    const endpoint='v1/execution-plans';
    const state=async()=>await (await fetch(origin+endpoint)).json() as PlanCatalog & {runs:ExecutionPlanRun[]};
    const ws=await (await fetch(origin+'workspace')).json() as Workspace;
    const added=await (await post('mutate',{expectedRevision:ws.revision,operation:{type:'addTask',title:'验证能量读数'}})).json() as Workspace;
    const task=added.tasks.find(t=>t.title==='验证能量读数')!;
    const plan=(await state()).plans[0];
    const version=plan.versions[0],ref={planId:plan.id,version:1};
    const calc=join(root,'calc');
    await mkdir(calc);
    await writeFile(join(calc,'OSZICAR'),' 3 F= -10 E0= -.105D+02 d E= -1\n 4 F= -11 E0= -12');
    const input={id:randomUUID(),taskId:task.id,ref,cwd:calc};
    expect((await post(endpoint+'/run',input)).status).toBe(409);
    expect((await post(endpoint,{action:'assign',ref,taskIds:[task.id]})).ok).toBe(true);
    expect((await post(endpoint+'/run',input)).status).toBe(400);
    expect((await post('storage/local',{path:calc})).ok).toBe(true);
    expect((await post(endpoint+'/run',input)).ok).toBe(true);
    await expect.poll(async()=>(await state()).runs[0]?.status,{timeout:7000}).toBe('succeeded');
    const run=(await state()).runs[0];
    expect(JSON.parse(run.output)).toEqual({ionic_step:3,energy_eV:-10.5});
    expect(run.sha256).toBe(version.sha256);
    expect((await post(endpoint+'/run',input)).status).toBe(200);
    expect((await state()).runs).toHaveLength(1);
    expect(await (await fetch(origin+endpoint+'/'+plan.id+'/1/script')).text()).toBe(version.script);
    const advice={ref,taskIds:[task.id]};
    const p=await (await post(endpoint+'/advice/preview',advice)).json();
    expect(JSON.parse(p.content).tasks[0].run.output).toBe(run.output);
    expect(p.content).not.toContain(calc);
    expect((await post(endpoint+'/advice/suggest',{...advice,fingerprint:'0'.repeat(64)})).status).toBe(409);
    const fromCanvas=await (await fetch(origin+'workspace')).json() as Workspace;
    expect(fromCanvas.tasks.find(t=>t.id===task.id)?.status).toBe('todo');
  } finally { await app.shutdown();await rm(root,{recursive:true,force:true}); }
},15000);
