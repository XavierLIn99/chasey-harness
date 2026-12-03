// @vitest-environment node
import { afterEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { executionPlans, ExecutionPlanConflictError } from '../task-server/execution-plans';
import { builtinExecutionPlan } from '../task-server/builtin-execution-plan';
import type { PlanTask, ScriptDraft } from '../src/tasks/execution-plans';

const paths: string[] = [];
afterEach(async () => { for (const path of paths.splice(0)) await rm(path, { recursive: true, force: true }); });
async function system() {
  const path = await mkdtemp(join(tmpdir(), 'chasey-plan-catalog-')); paths.push(path);
  const tasks: PlanTask[] = [{ id: '项目:1/A', title: '第一个任务' }, { id: '第二个', title: '第二个任务' }];
  const make = () => executionPlans(path, () => tasks);
  return { path, tasks, make, first: make(), other: make() };
}
const draft: ScriptDraft = {
  title: '读取能量', description: '', filename: '读取能量.py', runner: 'python', script: '# 能量\r\nprint(1)\r\n',
  note: '初稿', basisTaskIds: [],
};

it('keeps the locally archived built-in v1 when a later application bundles different bytes', async () => {
  const { path, first } = await system();
  const archived = structuredClone(builtinExecutionPlan);
  const script = 'print("old pinned script")\n';
  Object.assign(archived.versions[0], {script, sha256:createHash('sha256').update(script).digest('hex')});
  await mkdir(join(path,'execution-plans'));
  await writeFile(join(path,'execution-plans','builtin-v1.json'),JSON.stringify(archived));
  expect((await first.resolve({ planId:archived.id,version:1 })).script).toBe(script);
});

it('pins original script bytes and historical task names independently of future edits', async () => {
  const { tasks, first, make } = await system();
  expect((await first.state()).plans.map(p => p.id)).toEqual([builtinExecutionPlan.id]);
  const ids = tasks.map(t => t.id);
  const planId = randomUUID(), ref = { planId, version: 1 };
  await first.mutate({ action: 'create', requestId: planId, scope: 'special', draft: { ...draft, basisTaskIds: ids } });
  await first.mutate({ action: 'assign', ref, taskIds: ids });
  tasks[0].title = '后来的名称';
  await first.mutate({ action: 'revise', planId, expectedVersion: 1, draft: { ...draft, script: 'print(2)\n', basisTaskIds: [ids[0]] } });
  let stored = await make().state();
  expect(stored.bindings.map(b => b.version)).toEqual([1,1]);
  expect(stored.plans.at(-1)!.versions.map(v => v.basisTasks[0].title)).toEqual(['第一个任务','后来的名称']);
  expect(await first.resolve(ref)).toMatchObject({ script: draft.script, sha256: createHash('sha256').update(draft.script).digest('hex') });
  await first.mutate({ action:'assign', ref:{planId,version:2}, taskIds:[ids[0]] });
  stored = await first.state();
  expect(stored.bindings.find(b=>b.task.id===ids[1])?.version).toBe(1);
  expect(stored.bindings.find(b=>b.task.id===ids[0])?.version).toBe(2);
});

it('forks any pinned version and publishes a general copy only once without rebinding existing tasks', async () => {
  const { tasks, first, other } = await system();
  const planId = randomUUID(), from = {planId,version:1};
  const source = { entryId:randomUUID(), version:7 };
  await first.mutate({action:'create',requestId:planId,scope:'general',source,draft});
  const forkId=randomUUID(),fork={action:'fork',requestId:forkId,from,draft:{...draft,basisTaskIds:tasks.map(t=>t.id)}};
  await Promise.all([first.mutate(fork),other.mutate(fork)]);
  const pinned={planId:forkId,version:1};
  await first.mutate({action:'assign',ref:pinned,taskIds:[tasks[0].id]});
  await first.mutate({action:'revise',planId:forkId,expectedVersion:1,draft:{...draft,script:'print(3)'}});
  await Promise.all([first.mutate({action:'promote',from:pinned}),other.mutate({action:'promote',from:pinned})]);
  const state=await other.state(),copies=state.plans.filter(p=>p.scope==='general'&&p.parent?.planId===forkId);
  expect(copies).toHaveLength(1);
  expect(copies[0]).toMatchObject({source,parent:pinned,versions:[{version:1,script:draft.script}]});
  expect(state.bindings).toEqual([{...pinned,task:tasks[0]}]);
  expect(state.plans.find(p=>p.id===forkId)).toMatchObject({scope:'special',parent:from});
});

it('serializes concurrent writers and rejects stale revisions, changed retries and unsafe script paths', async () => {
  const { first, other }=await system(), planId=randomUUID();
  const input={action:'create',requestId:planId,scope:'special',draft};
  await Promise.all([first.mutate(input),other.mutate(input)]);
  await expect(other.mutate({...input,draft:{...draft,title:'其他'}})).rejects.toBeInstanceOf(ExecutionPlanConflictError);
  const rev={action:'revise',planId,expectedVersion:1,draft};
  const attempts=await Promise.allSettled([first.mutate(rev),other.mutate({...rev,draft:{...draft,note:'另一修改'}})]);
  expect(attempts.filter(r=>r.status==='fulfilled')).toHaveLength(1);
  expect(attempts.find(r=>r.status==='rejected')?.reason).toBeInstanceOf(ExecutionPlanConflictError);
  for(const filename of ['../../other.py','-c','/tmp/unsafe']) {
    await expect(first.mutate({...input,requestId:randomUUID(),draft:{...draft,filename}})).rejects.toThrow();
  }
  await expect(first.mutate({action:'assign',ref:{planId,version:1},taskIds:['不存在']})).rejects.toThrow();
  expect((await other.state()).plans.find(p=>p.id===planId)?.versions).toHaveLength(2);
});
