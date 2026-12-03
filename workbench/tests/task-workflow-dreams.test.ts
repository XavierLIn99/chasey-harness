// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workflowLibrary } from '../task-server/workflow-library';
import { createWorkflowDreams } from '../task-server/workflow-dreams';
import * as mining from '../task-server/workflow-dream-miner';
import type { WorkflowDraft, WorkflowEntry, WorkflowSession } from '../src/tasks/workflow-library';

const roots: string[] = [];
const services: ReturnType<typeof createWorkflowDreams>[] = [];
const day = 24 * 3600000;
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'chasey-dreams-'));
  roots.push(root);
  return root;
}
const draft: WorkflowDraft = {
  kind:'workflow', title:'比较末步能量和受力', purpose:'读取优化输出', steps:['比较可动原子的力'], checks:['核对步数'],
  evidence:['a','b'].map(key => ({
    title:'例子', locator:'backup/codex/' + key.repeat(64) + '#byte=0',
    source:'codex', role:'user', excerpt:'处理这次计算前先核对约束、能量和最后一步的最大力。',
  })),
};
function sampled(key: string, value: WorkflowDraft = draft) {
  return {candidates:[{key,draft:value}],scanned:2,partial:0,readErrors:0};
}
async function backup(root: string, key: string) {
  const folder = join(root,'chat-backups','codex',key.repeat(64));
  await mkdir(folder,{recursive:true});
  const row = JSON.stringify({role:'user',content:'核对本次 VASP 作业的终态结构。'})+'\n';
  await writeFile(join(folder,'messages.jsonl'),row);
  await writeFile(join(folder,'meta.json'),JSON.stringify({name:key, bytes:Buffer.byteLength(row),modifiedAt:new Date().toISOString(),messageCount:1}));
}
async function done(s: ReturnType<typeof createWorkflowDreams>) {
  await vi.waitFor(async () => { expect((await s.get()).running).toBe(false); }, {interval:5, timeout:4000});
  return s.get();
}
afterEach(async () => {
  await Promise.all(services.splice(0).map(s=>s.stop()));
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map(path=>rm(path,{recursive:true,force:true})));
});

describe('experience review', () => {
  it('only reads imported chats, publishes a draft once, and preserves reviewed versions and recent links across restarts', async () => {
    const root = await fixture();
    const localDir = join(root,'.codex','sessions');
    await mkdir(localDir,{recursive:true});
    await writeFile(join(localDir,'live.jsonl'),'{"role":"user","content":"live chat"}\n');
    await Promise.all(['a','b'].map(k=>backup(root,k)));
    const analyze = vi.spyOn(mining,'mineWorkflowDreams').mockImplementation(async (sessions,preview) => {
      expect(sessions.every(s=>s.origin==='backup')).toBe(true);
      expect((await preview(sessions[0].id,0,1)).items[0].excerpt).toContain('VASP');
      return sampled('go-review');
    });
    const lib = workflowLibrary(root,root); services.push(lib.dreaming);
    expect(await lib.dreaming.get()).toMatchObject({enabled:false,lastRun:null,running:false});
    expect((await lib.dreaming.run()).running).toBe(true);
    const first = (await done(lib.dreaming)).lastRun!;
    expect(first).toMatchObject({scanned:2,created:1,unchanged:false});
    const id=first.entryIds[0];
    const entry = (await lib.state()).workflows[0];
    expect(entry).toMatchObject({id,versions:[{status:'draft',version:1,evidence:draft.evidence}]});
    expect(await lib.exportVerified()).toBe('');
    await lib.handle('save',{id,expectedVersion:1,status:'verified',draft:{...draft,title:'已复核的名称'}});
    await lib.dreaming.stop();

    const reopened=workflowLibrary(root,root); services.push(reopened.dreaming);
    await reopened.dreaming.run();
    expect(await done(reopened.dreaming)).toMatchObject({lastRun:{created:0,scanned:0,unchanged:true,entryIds:[]},recentEntryIds:[id]});
    expect(analyze).toHaveBeenCalledTimes(1);
    await backup(root,'c');
    await reopened.dreaming.run();
    expect((await done(reopened.dreaming)).lastRun).toMatchObject({created:0,unchanged:false});
    expect(analyze).toHaveBeenCalledTimes(2);
    expect((await reopened.state()).workflows[0].versions.map(v=>v.status)).toEqual(['draft','verified']);
  });

  it('ignores candidates already represented by a human entry with the same evidence', async () => {
    const root=await fixture();
    await backup(root,'a');
    const lib=workflowLibrary(root,root); services.push(lib.dreaming);
    await lib.handle('save',{status:'verified',expectedVersion:0,draft:{...draft,title:'人工整理过的计算方法'}});
    vi.spyOn(mining,'mineWorkflowDreams').mockResolvedValue(sampled('go-review'));
    await lib.dreaming.run();
    expect((await done(lib.dreaming)).lastRun?.created).toBe(0);
    expect((await lib.state()).workflows).toHaveLength(1);
  });

  it('joins overlapping requests, retries unreadable sources, and honors daily scheduling after restart', async () => {
    const root=await fixture();
    const sessions: WorkflowSession[]=[];
    const deps = {list: async()=>sessions, preview:vi.fn(), entries:async()=>[], insert:vi.fn(), mine:vi.fn()};
    let release!: () => void;
    const gate = new Promise<void>(resolve=>{release=resolve;});
    deps.mine.mockImplementationOnce(async()=>{await gate;return {candidates:[], scanned:1, partial:1,readErrors:1};})
      .mockResolvedValue({candidates:[],scanned:1,partial:0,readErrors:0});
    const s=createWorkflowDreams(root,deps); services.push(s);
    const enabled=await s.configure(true);
    expect(Math.abs(Date.parse(enabled.nextRunAt!) - Date.now() - day)).toBeLessThan(1000);
    expect((await Promise.all([s.run(),s.run()])).every(row=>row.running)).toBe(true);
    await s.configure(false); release();
    const failed=await done(s);
    expect(failed).toMatchObject({enabled:false,error:expect.any(String),nextRunAt:null,lastRun:{partial:1}});
    expect(deps.mine).toHaveBeenCalledTimes(1);
    await s.run();
    const ok=await done(s);
    expect(ok).toMatchObject({error:null,lastRun:{unchanged:false}});
    expect(deps.mine).toHaveBeenCalledTimes(2);
    const scheduled=await s.configure(true);
    expect(Date.parse(scheduled.nextRunAt!)-Date.parse(ok.lastRun!.finishedAt)).toBe(day);
    await s.stop();
    const path=join(root,'workflow-dreams.json');
    const saved=JSON.parse(await readFile(path,'utf8'));
    saved.nextRunAt=new Date(Date.now()-1000).toISOString();
    await writeFile(path,JSON.stringify(saved));
    const restarted=createWorkflowDreams(root,deps); services.push(restarted);
    await restarted.start();
    await vi.waitFor(async()=>expect((await restarted.get()).lastRun?.unchanged).toBe(true),{interval:5,timeout:3000});
    expect(deps.mine).toHaveBeenCalledTimes(2);
  });

  it('recovers idempotently if a scan already published one candidate before a write failed', async () => {
    const root=await fixture();
    const entries: WorkflowEntry[]=[];
    const second: WorkflowDraft={...draft,title:'导出分子振动轨迹',evidence:draft.evidence.map(e=>({...e,locator:e.locator+'-more'}))};
    let fail=true;
    const deps={list:async()=>[],preview:vi.fn(),entries:async()=>[...entries],
      mine:vi.fn().mockResolvedValue({candidates:[{key:'go',draft},{key:'vibration',draft:second}],scanned:2,partial:0,readErrors:0}),
      insert:async(id:string,d:WorkflowDraft)=>{
        if(fail && d===second) throw Error('interrupted');
        const row:WorkflowEntry={id,versions:[{...d,status:'draft',note:'',version:1,createdAt:new Date().toISOString()}]};
        entries.push(row);return row;
      }};
    const s=createWorkflowDreams(root,deps); services.push(s);
    await s.run();expect((await done(s)).error).toBeTruthy();
    expect(entries).toHaveLength(1);
    await s.stop();fail=false;
    const reopened=createWorkflowDreams(root,deps); services.push(reopened);
    await reopened.run();
    expect(await done(reopened)).toMatchObject({error:null,lastRun:{created:2,entryIds:entries.map(e=>e.id)}});
    expect(entries).toHaveLength(2);
  });
});
