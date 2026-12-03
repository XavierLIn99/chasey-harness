// @vitest-environment node
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { executionPlanRuns, type PlanRunInput } from '../task-server/execution-plan-runs';

const stores: ReturnType<typeof executionPlanRuns>[] = [];
const roots: string[] = [];
async function setup(options?: Parameters<typeof executionPlanRuns>[1]) {
  const dir = await mkdtemp(join(tmpdir(),'chasey-plan-run-test-'));
  roots.push(dir);
  const service = executionPlanRuns(dir, options);
  stores.push(service);
  return {dir,service};
}
afterEach(async () => {
  await Promise.all(stores.splice(0).map(s => s.stop()));
  await Promise.all(roots.splice(0).map(dir => rm(dir,{recursive:true,force:true})));
});
function input(script: string, changes: Partial<PlanRunInput> = {}): PlanRunInput {
  return {id:randomUUID(), taskId:'任务-1', taskTitle:'固定版本执行', planId:randomUUID(), version:2,
    sha256:createHash('sha256').update(script).digest('hex'), runner:'bash', filename:'脚本-v2.sh',
    cwd:null, script,...changes};
}
async function finished(service: ReturnType<typeof executionPlanRuns>,id: string) {
  for (let i = 0; i < 400; i++) {
    const r = (await service.list()).find(r=>r.id===id);
    if (r && r.status!=='running') return r;
    await wait(10);
  }
  throw Error('脚本未结束');
}

describe('fixed local execution', () => {
  it('records actual execution of immutable bytes for one task and an idempotent retry, keeping the per-run context', async () => {
    const {dir,service} = await setup();
    const cwd = join(dir, 'registered calculation folder');
    await mkdir(cwd);
    const row = input("import os, json\nfrom pathlib import Path\nc = json.loads(Path(os.environ['CHASEY_TASK_CONTEXT']).read_text())\nwith open('seen.txt','a') as f: f.write('once\\n')\nprint(c['taskTitle'], c['taskContext']['task']['id'])\n", {
      runner:'python', filename:'read context.py', taskContext:{task:{id:'unique'}}, cwd,
    });
    const [first,second] = await Promise.all([service.start(row),service.start({...row,taskTitle:'renamed; retry'})]);
    expect(first.id).toBe(second.id);
    const done = await finished(service,row.id);
    expect(done).toMatchObject({status:'succeeded', output:'固定版本执行 unique\n', taskId:row.taskId,
      sha256:row.sha256, planId:row.planId, version:2, cwd, requestedCwd:cwd, exitCode:0});
    expect(await readFile(join(cwd,'seen.txt'),'utf8')).toBe('once\n');
    expect(await readFile(join(dir,'execution-plan-runs',row.id,'script',row.filename),'utf8')).toBe(row.script);
    await service.stop();
    const restarted = executionPlanRuns(dir);
    stores.push(restarted);
    expect(await restarted.start(row)).toEqual(done);
    await expect(restarted.start({...row,version:3})).rejects.toThrow('执行编号');
    expect(await readFile(join(cwd,'seen.txt'),'utf8')).toBe('once\n');
  });
  it('checks the script fingerprint and entry point before publishing a run', async () => {
    const {service} = await setup();
    const row = input('printf verified');
    await expect(service.start({...row,script:'printf changed'})).rejects.toThrow('摘要');
    await expect(service.start({...row,filename:'../other.sh'})).rejects.toThrow('文件名');
    expect(await service.list()).toEqual([]);
  });
  it('keeps a private workspace, propagates script failure and limits accumulated output', async () => {
    const {service} = await setup({outputLimit:16});
    const failed = input("printf 'input error' >&2\nexit 7\n");
    await service.start(failed);
    expect(await finished(service,failed.id)).toMatchObject({status:'failed',exitCode:7,output:'input error', requestedCwd:null});
    const noisy = input('while true; do printf 123456789; done');
    await service.start(noisy);
    const done = await finished(service,noisy.id);
    expect(done.status).toBe('failed');
    expect(done.error).toContain('输出');
    expect(done.output.length).toBe(16);
  });
  it('cancels outstanding script descendants when stopping and does not count interruption as success', async () => {
    const {service,dir} = await setup();
    const row = input("(sleep 0.6; touch leaked) &\ntouch started\nsleep 5\n",{cwd:dir});
    await service.start(row);
    let started = false;
    for (let i=0; i<100 && !started; i++) {
      started = await access(join(dir,'started')).then(()=>true,()=>false);
      if (!started) await wait(10);
    }
    expect(started).toBe(true);
    expect(service.activeCount()).toBe(1);
    await service.stop();
    expect((await service.list())[0].status).toBe('cancelled');
    expect(service.activeCount()).toBe(0);
    await wait(700);
    await expect(access(join(dir,'leaked'))).rejects.toMatchObject({code:'ENOENT'});
  });
  it('enforces timeout and independent cancellation, preserving the terminal result', async () => {
    const {service} = await setup({timeoutMs:200});
    const slow = input('sleep 10');
    await service.start(slow);
    expect(await finished(service,slow.id)).toMatchObject({status:'failed',error:expect.stringContaining('时间')});
    const manual = input('sleep 10');
    await service.start(manual);
    expect(await service.cancel(manual.id)).toMatchObject({status:'cancelled'});
    expect(await service.start(manual)).toMatchObject({status:'cancelled'});
  });
  it('retains unfinished attempts after a restart without resubmitting the script', async () => {
    const {dir,service} = await setup();
    const row = input('printf once');
    await service.start(row);
    const done = await finished(service,row.id); await service.stop();
    const path = join(dir,'execution-plan-runs',row.id,'run.json');
    await writeFile(path,JSON.stringify({...done,status:'running',exitCode:undefined,finishedAt:undefined}));
    const reopened = executionPlanRuns(dir); stores.push(reopened);
    expect(await reopened.start(row)).toMatchObject({status:'failed',error:expect.stringContaining('中断')});
    expect((await reopened.list()).length).toBe(1);
  });
});
