// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, mkdir, readFile, readdir, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTaskServer, buildTaskContext } from '../task-server/server';
import * as storage from '../task-server/archer-storage';
import type { Workspace } from '../src/tasks/types';
import { ruleKey, type TrackingProfile } from '../src/tasks/tracking';

const apps: Awaited<ReturnType<typeof createTaskServer>>[] = [];
afterEach(async () => { for (const app of apps.splice(0)) await app.shutdown(); });
async function fixture(options: { slow?: boolean; invalidPlan?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'chasey-task-api-'));
  const cli = join(root, 'fake-codex');
  const plan = options.invalidPlan ? { tasks: [{ id: 'a', title: 'A', description: '', dependsOn: ['b'] }, { id: 'b', title: 'B', description: '', dependsOn: ['a'] }] } : { tasks: [{ id: 'a', title: '准备模型', description: '确认输入与约束', dependsOn: [] }, { id: 'b', title: '检查结果', description: '分析前一步产物', dependsOn: ['a'] }] };
  await writeFile(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log('codex-cli test'); process.exit(0); }
if (args[0] === 'login') { console.error('Logged in using ChatGPT'); process.exit(0); }
let prompt=''; process.stdin.on('data', chunk => prompt += chunk);
process.stdin.on('end', () => {
  fs.writeFileSync('received-args.json', JSON.stringify(args));
  fs.writeFileSync('received-prompt.txt', prompt);
  setTimeout(() => {
    fs.writeFileSync('result.md', '# 本地测试产物');
    const answer = args.includes('--output-schema') ? ${JSON.stringify(JSON.stringify(plan))} : '已生成 result.md，请人工核对。';
    fs.writeFileSync(args[args.indexOf('-o') + 1], answer);
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:answer}}));
  }, ${options.slow ? 20000 : 30});
});
`, { mode: 0o700 });
  const staticDir = join(root, 'dist-tasks');
  await mkdir(join(staticDir, 'assets'), { recursive: true });
  await writeFile(join(staticDir, 'tasks.html'), '<!doctype html><h1>Task canvas</h1>');
  const app = await createTaskServer({ root, codexPath: cli }); apps.push(app);
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const port = (app.server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const get = (path: string) => fetch(base + path);
  const post = (path: string, input: unknown, extra: Record<string, string> = {}) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Chasey-Client': 'task-canvas', ...extra }, body: JSON.stringify(input) });
  const add = async () => {
    const response = await post('/api/mutate', { expectedRevision: app.getWorkspace().revision, operation: { type: 'addTask', title: '独立测试任务' } });
    expect(response.status).toBe(200);
    const state: Workspace = await response.json(); return state.tasks.at(-1)!;
  };
  return { app, root, base, get, post, add };
}

describe('local task API', () => {
  it('resolves a type against the library and accepts a concurrent retried create once, while a stale new create conflicts', async () => {
    const f = await fixture();
    const mutate = (operation:unknown, expectedRevision=f.app.getWorkspace().revision) => f.post('/api/mutate',{operation,expectedRevision});
    const projectId = f.app.getWorkspace().tasks[0].id;
    const template = await (await f.post('/api/v1/workflows/catalog-save',{expectedVersion:0,draft:{
      kind:'workflow',title:'频率流程',purpose:'检查振动',steps:['准备文件','读取频率'],checks:[],
    }})).json();
    const workflow = {entryId:template.id, version:1, title:template.title};
    const typeId = crypto.randomUUID();
    const definition = {id:typeId,projectId,name:'频率',workflow};
    expect((await mutate({type:'saveProjectTaskType',definition:{...definition,workflow:{...workflow,title:'与目录不符'}}})).ok).toBe(false);
    expect((await mutate({type:'saveProjectTaskType',definition})).ok).toBe(true);
    const start = f.app.getWorkspace();
    const create = {type:'createProjectTask',projectId,typeId,id:crypto.randomUUID(),title:'甲表面频率'};
    const results = await Promise.all([mutate(create,start.revision),mutate(create,start.revision)]);
    expect(results.map(r=>r.status)).toEqual([200,200]);
    expect(f.app.getWorkspace().revision).toBe(start.revision+1);
    expect(f.app.getWorkspace().tasks.filter(t=>t.parentId===create.id).map(t=>t.title)).toEqual(['准备文件','读取频率']);
    expect((await mutate({...create,id:crypto.randomUUID()},start.revision)).status).toBe(409);
    expect((await mutate({...create,title:'不同内容'},start.revision)).status).toBe(409);
    expect((await mutate({type:'deleteProjectTaskType',projectId,id:typeId})).ok).toBe(true);
    expect((await mutate(create,start.revision)).status).toBe(200);
    const disk=JSON.parse(await readFile(join(f.root,'.task-data','workspace.json'),'utf8')) as Workspace;
    expect(disk.tasks.find(t=>t.id===create.id)).toMatchObject({librarySource:workflow});
    expect(disk.tasks.find(t=>t.id===create.id)?.projectTypeId).toBeUndefined();
  });

  it('persists sibling inserts and cross-project moves for both the canvas and its assistant context', async () => {
    const f = await fixture();
    const mutate = (operation: unknown) => f.post('/api/mutate', {expectedRevision:f.app.getWorkspace().revision, operation});
    const root = f.app.getWorkspace().tasks[0];
    const first = f.app.getWorkspace().tasks.find(t => t.parentId === root.id)!;
    const id = crypto.randomUUID();
    expect((await mutate({type:'addTask', id, title:'插入节点', parentId:root.id, relativeTo:{siblingId:first.id,side:'before'}})).status).toBe(200);
    expect((await (await f.get('/api/v1/tasks/' + root.id)).json()).children[0].id).toBe(id);
    const other = await f.add();
    const op = {type:'moveTask', id, parentId:other.id};
    expect((await mutate(op)).status).toBe(200);
    const onDisk = JSON.parse(await readFile(join(f.root,'.task-data/workspace.json'),'utf8')) as Workspace;
    expect(onDisk.tasks.find(t => t.id === id)?.parentId).toBe(other.id);
    expect((await (await f.get('/api/v1/tasks/' + id)).json()).ancestors.map((t:{id:string}) => t.id)).toEqual([other.id]);
    expect((await mutate({...op,parentId:id})).ok).toBe(false);
    expect(await (await f.get('/api/workspace')).json()).toEqual(onDisk);
  });

  it('keeps assistant choices scoped to the local user and never silently invokes another provider', async () => {
    const alice = await fixture(), bob = await fixture();
    const preference = '/api/v1/assistant-preference';
    const ui = { 'X-Chasey-Client':'task-canvas' };
    const read = async (base: string) => (await fetch(base + preference,{ headers:ui })).json();
    expect(await read(alice.base)).toEqual({selection:null});
    expect((await alice.get(preference)).status).toBe(403);
    await alice.post(preference,{selection:{id:'codex'}});
    expect(await read(bob.base)).toEqual({selection:null});
    expect((await bob.post(preference,{selection:{id:'custom',name:' '}})).status).toBe(400);
    await bob.post(preference,{selection:{id:'custom',name:'实验室助手'}});
    await bob.post(preference,{selection:{id:'codex'},ifUnset:true});
    expect(await read(bob.base)).toEqual({selection:{id:'custom',name:'实验室助手'}});
    const checks = '/api/v1/personal-checks';
    await bob.post(checks,{action:'upsert',item:{id:'viewer',name:'项目查看器',kind:'app',path:join(bob.root,'viewer')}});
    const inspect = await bob.post('/api/v1/tool-install/inspect',{tool:'other',checkId:'viewer'});
    expect(inspect.status).toBe(200);
    const { id:reportId } = await inspect.json();
    const ask = '/api/v1/tool-install/advice';
    expect((await bob.post(ask,{reportId,assistant:'codex'})).status).toBe(409);
    expect(await (await bob.post(ask,{reportId,assistant:'custom'})).json()).toMatchObject({mode:'handoff'});
    await bob.post(preference,{selection:{id:'none'}});
    expect((await bob.post(ask,{reportId,assistant:'custom'})).status).toBe(409);
    expect(await read(alice.base)).toEqual({selection:{id:'codex'}});
    expect(await (await alice.get('/api/export')).text()).not.toContain('assistant-preference');
    expect(await (await bob.get('/api/export')).text()).not.toContain('实验室助手');
  });

  it('keeps each person’s startup preference and checks private across restarts', async () => {
    const f = await fixture();
    const headers = { 'X-Chasey-Client': 'task-canvas' };
    const checks = '/api/v1/personal-checks';
    const guide = '/api/v1/setup-guide';
    const fromCanvas = (path: string) => fetch(f.base + path, { headers });
    expect((await f.get(checks)).status).toBe(403);
    expect(await (await fromCanvas(guide)).json()).toEqual({ autoShow: true, checkCount: 0, clusterCount: 0 });
    expect(await (await fromCanvas(checks)).json()).toEqual({ items: [] });
    expect(await (await f.post(checks + '/run', {})).json()).toMatchObject({ items: [] });
    const folder = join(f.root, '.task-data');
    expect(await readdir(folder)).not.toContain('personal-setup.json');
    const viewer = { id: 'viewer', name: '个人查看器', kind: 'app', path: join(f.root, 'NotInstalled') };
    const library = { id: 'research', name: '分析环境', kind: 'python', module: 'json', path: join(f.root, 'MissingPython') };
    const changes = await Promise.all([
      f.post(guide, { autoShow: false }),
      f.post(checks, { action: 'upsert', item: viewer }),
      f.post(checks, { action: 'upsert', item: library }),
    ]);
    expect(changes.map(result => result.status)).toEqual([200, 200, 200]);
    expect(await (await fromCanvas(guide)).json()).toEqual({ autoShow: false, checkCount: 2, clusterCount: 0 });
    expect((await f.post(checks + '/run', { id: 'unknown' })).status).toBe(404);
    const single = await (await f.post(checks + '/run', { id: viewer.id })).json();
    expect(single.items).toHaveLength(1);
    expect(single.items[0]).toMatchObject({ id: viewer.id, status: 'missing' });
    expect(await (await f.get('/api/v1/local-tools')).json()).toEqual({ enabled: false, tools: [] });
    expect(await (await f.get('/api/export')).text()).not.toContain(library.path);
    expect(await (await f.post(checks, { action: 'remove', id: viewer.id })).json()).toEqual({ items: [library] });
    const { personalSetupStore } = await import('../task-server/personal-setup');
    expect(await personalSetupStore(folder).get()).toEqual({ autoShow: false, items: [library] });
  });

  it('checks local tools on demand while sharing is off and keeps the results private', async () => {
    const f = await fixture();
    const endpoint = '/api/v1/local-tools';
    const app = join(f.root, process.platform === 'win32' ? 'ovito.exe' : 'ovito');
    await writeFile(app, 'unused executable fixture', { mode: 0o755 });
    const input = { pythonPath: join(f.root, 'missing-python'), appPaths: { ovito: app, vesta: join(f.root, 'missing-app') } };
    expect((await f.get(endpoint + '/detect')).ok).toBe(false);
    expect((await f.post(endpoint + '/detect', input, { 'X-Chasey-Client': '' })).status).toBe(403);
    const result = await f.post(endpoint + '/detect', input);
    expect(result.status).toBe(200);
    const { items } = await result.json();
    expect(items).toHaveLength(4);
    expect(items).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'ovito', status: 'found', path: app }),
      expect.objectContaining({ key: 'vesta', status: 'missing' }),
      expect.objectContaining({ key: 'ase', status: 'unchecked' }),
      expect.objectContaining({ key: 'pymatgen', status: 'unchecked' }),
    ]));
    const state = { enabled: false, tools: [] };
    expect(await (await f.get(endpoint)).json()).toEqual(state);
    expect(await (await fetch(f.base + endpoint + '/settings', { headers: { 'X-Chasey-Client': 'task-canvas' } })).json()).toEqual(state);
    expect((await f.post(endpoint + '/detect', { pythonPath: './relative' })).status).toBe(400);
  });

  it('keeps optional local tool settings out of task backups and gates access when disabled', async () => {
    const f = await fixture();
    const endpoint = '/api/v1/local-tools';
    const ui = { 'X-Chasey-Client': 'task-canvas' };
    const noClient = { 'X-Chasey-Client': '' };
    const tool = { id: 'viewer', name: 'My viewer', kind: 'app', path: join(f.root, 'My Viewer.app') };
    const edit = { action: 'upsert', tool };
    expect(await (await f.get(endpoint)).json()).toEqual({ enabled: false, tools: [] });
    expect((await f.get(endpoint + '/settings')).status).toBe(403);
    expect((await f.post(endpoint, { action: 'setEnabled', enabled: true }, noClient)).status).toBe(403);
    expect((await f.post(endpoint, edit, noClient)).ok).toBe(false);
    expect((await f.post(endpoint, { action: 'setEnabled', enabled: true })).ok).toBe(true);
    expect(await (await f.post(endpoint, edit, noClient)).json()).toEqual({ enabled: true, tools: [tool] });
    expect((await f.post(endpoint + '/check', { id: tool.id }, noClient)).status).toBe(403);
    expect(await (await f.post(endpoint + '/check', { id: tool.id })).json()).toMatchObject({ ok: false });
    expect(await (await f.get('/api/export')).text()).not.toContain(tool.path);
    await f.post(endpoint, { action: 'setEnabled', enabled: false });
    expect(await (await f.get(endpoint)).json()).toEqual({ enabled: false, tools: [] });
    expect(await (await fetch(f.base + endpoint + '/settings', { headers: ui })).json()).toEqual({ enabled: false, tools: [tool] });
  });

  it('previews the offline listing counts and requires confirmation for the exact location', async () => {
    const f = await fixture();
    const data = join(f.root, '.task-data');
    const root = { path: '/work/GO', entries: [], truncated: false, savedAt: new Date().toISOString() };
    await writeFile(join(data, 'ssh-clusters.json'), JSON.stringify({version:2, hosts:['in-use'], paused:[], minutes:0}));
    await writeFile(join(data, 'archer2-directories.json'), JSON.stringify([root]));
    await writeFile(join(data, 'tree-cache-archer2.json'), JSON.stringify([{...root, path: '/work/GO/01'}]));
    await writeFile(join(data, 'directories-in-use.json'), JSON.stringify([root]));
    const cache = '/api/storage/archer2/cache';
    expect(await (await f.get(cache)).json()).toEqual({roots:1, branches:1});
    expect((await f.post(cache, {})).status).toBe(400);
    expect((await f.post(cache, {confirmHost:'in-use'})).status).toBe(400);
    expect((await f.post(cache, {confirmHost:'archer2'}, {'X-Chasey-Client':''})).status).toBe(403);
    expect(await (await f.get(cache)).json()).toEqual({roots:1, branches:1});
    const hosts = ['local','in-use'];
    expect(await (await f.post(cache, {confirmHost:'archer2'})).json()).toEqual({hosts});
    expect(await (await f.get('/api/storage/hosts')).json()).toEqual(hosts);
    expect(await (await f.get('/api/storage/in-use/cache')).json()).toEqual({roots:1, branches:0});
    expect(await (await f.post('/api/storage/in-use/cache', {confirmHost:'in-use'})).json()).toEqual({hosts});
  });
  it('opens the registered remote host’s own home as a saved tree root', async () => {
    const f = await fixture();
    await writeFile(join(f.root, '.task-data', 'ssh-clusters.json'), JSON.stringify({ version: 2, hosts: ['remote-test'], minutes: 0, paused: [] }));
    const remote = vi.spyOn(storage, 'readRemoteHomeDirectory').mockResolvedValue({
      path: '/home/research user', truncated: false, entries: [{ name: 'work', kind: 'directory', bytes: 8, modified: 42 }],
    });
    try {
      expect((await f.post('/api/storage/local/home', {})).status).toBe(400);
      expect((await f.post('/api/storage/unregistered/home', {})).status).toBe(400);
      expect((await f.get('/api/storage/remote-test/home')).status).toBe(405);
      expect(remote).not.toHaveBeenCalled();
      const r = await f.post('/api/storage/remote-test/home', {});
      expect(r.status).toBe(200);
      expect(remote).toHaveBeenCalledWith('remote-test', undefined);
      const saved = await r.json();
      expect(saved[0]).toMatchObject({ path: '/home/research user', entries: [{ name: 'work' }] });
      expect(await (await f.get('/api/storage/remote-test/branches?root=%2Fhome%2Fresearch%20user')).json()).toEqual(saved);
    } finally { remote.mockRestore(); }
  });
  it('persists editable tracking types, validates job assignments, and invalidates file values after rule edits', async () => {
    const f = await fixture();
    const types = '/api/v1/tracking/types', jobs = '/api/v1/tracking/jobs';
    const ref = {host:'test-hpc', jobId:'42', submittedAt:'2025-02-01T00:00:00'};
    const fields:TrackingProfile['fields'] = [
      { id:'gap', name:'带隙', kind:'number', unit:'eV', source:{file:'results/out.json', selector:'gap', format:'json'} },
      { id:'note', name:'备注', kind:'text', unit:'' },
    ];
    const profile:TrackingProfile = {id:'electronic', name:'电子性质', metrics:['energy'], fields};
    const dir = join(f.root,'.task-data');
    await writeFile(join(dir,'ssh-clusters.json'), JSON.stringify({version:2, hosts:[ref.host], minutes:0, paused:[]}));
    const snapshot = join(dir,'cluster-check-test-hpc.json');
    const job = {id:ref.jobId, submittedAt:ref.submittedAt, name:'bands', state:'RUNNING', files:{
      profile:profile.id, readings:{gap:{rule:ruleKey(fields[0]),value:0}},
    }};
    const observation = {checkedAt:new Date().toISOString(), connected:true, scheduler:'Slurm', vasp:null, jobs:{total:1,sample:[job]}};
    await writeFile(snapshot,JSON.stringify(observation));
    const defaults:TrackingProfile[] = await (await f.get(types)).json();
    const go = defaults.find(t=>t.id==='go')!;
    expect(go.metrics).toEqual(expect.arrayContaining(['maxForce','ediffg','energy','convergence']));
    expect((await f.post(types, {profile:{...go,name:'我的 GO'},expected:go})).status).toBe(200);
    expect((await f.post(types, {profile:go,expected:go})).status).toBe(409);
    expect((await f.post(types, {profile,expected:null})).status).toBe(200);
    expect((await f.post(types, {profile,expected:null})).status).toBe(409);
    expect((await f.post(jobs, {...ref,submittedAt:'2025-02-02T00:00:00',typeId:profile.id})).status).toBe(400);
    expect((await f.post(jobs, {...ref,typeId:'missing'})).status).toBe(400);
    expect((await f.post(jobs, {...ref,typeId:profile.id,values:{note:'复核能量'}})).status).toBe(200);
    const stored = await (await f.get('/api/export')).json() as Workspace;
    expect(stored.trackingTypes).toContainEqual(profile);
    expect(stored.jobMonitors?.[0]).toMatchObject({...ref,typeId:profile.id,readings:[{profile:profile.id,field:'note',value:'复核能量'}]});
    expect((await f.post('/api/import',{workspace:stored})).status).toBe(200);
    expect(await (await f.get(jobs)).json()).toMatchObject([{...ref,typeId:profile.id,typeSource:'manual',values:{note:'复核能量'},fileReadings:{gap:{value:0}}}]);
    const edited = structuredClone(profile);
    edited.fields[0].source!.selector = 'energy.gap';
    expect((await f.post(types,{profile:edited,expected:profile})).status).toBe(200);
    expect((await (await f.get(jobs)).json())[0].fileReadings).toEqual({});
    const rev = f.app.getWorkspace().revision;
    const setFile = (file:string) => ({...edited,fields:[{...fields[0],source:{...fields[0].source,file}},fields[1]]});
    for (const file of ['../sibling/result.json','/absolute/result.json','results/../../other.json']) {
      expect((await f.post(types,{profile:setFile(file)})).status).toBe(400);
    }
    expect((await f.post(types,{profile:{...edited, fields:[fields[0]]}})).status).toBe(400);
    expect((await f.post(jobs,{...ref,values:{note:'invalid partial update',gap:2}})).status).toBe(400);
    expect(f.app.getWorkspace().revision).toBe(rev);
    await writeFile(snapshot,JSON.stringify({...observation,jobs:{total:0,sample:[]}}));
    expect(await (await f.get(jobs)).json()).toMatchObject([{...ref,typeId:profile.id,values:{note:'复核能量'},fileReadings:{},state:'未列入当前快照'}]);
    expect((await f.post(jobs,{...ref,valuesFor:profile.id,values:{note:null},typeId:null})).status).toBe(200);
    expect(await (await f.get(jobs)).json()).toEqual([]);
  });
  it('shares one field across types, detects conflicting edits, and checks a draft without saving it', async () => {
    const f = await fixture();
    const base = '/api/v1/tracking';
    const {resources} = await (await f.get(base)).json();
    expect(resources.check).toEqual({path:base + '/check', methods:['POST']});
    expect((await f.get(resources.check.path)).status).toBe(405);
    expect(await (await f.get(resources.library.path)).json()).toEqual([]);

    const field = {id:'bond', name:'键长', kind:'number', unit:'Å',
      source:{file:'summary.json', format:'json', selector:'bond'}};
    const saveField = (edit:unknown) => f.post(resources.library.path, edit);
    expect((await saveField({field,expected:null})).status).toBe(200);
    const types = await (await f.get(resources.types.path)).json() as TrackingProfile[];
    const go = types.find(p=>p.id === 'go')!;
    const combined = {...go, fieldRefs:[field.id]};
    const custom = {id:'surface',name:'表面任务',metrics:[],fields:[],fieldRefs:[field.id]};
    expect((await f.post(resources.types.path, {profile:combined,expected:go})).status).toBe(200);
    expect((await f.post(resources.types.path, {profile:custom,expected:null})).status).toBe(200);
    expect((await saveField({remove:field.id, expected:field})).status).toBe(409);
    const updated = {...field, source:{...field.source,selector:'geom.length'}};
    expect((await saveField({field:updated, expected:field})).status).toBe(200);
    expect((await saveField({field, expected:field})).status).toBe(409);
    const resolved = await (await f.get(resources.types.path + '?resolved=1')).json() as TrackingProfile[];
    for (const id of ['go','surface']) expect(resolved.find(p=>p.id===id)?.fields).toEqual([updated]);
    expect(await (await f.get(resources.types.path)).json()).toContainEqual(combined);

    const ref = {host:'local-test',jobId:'591',submittedAt:'2026-01-01T01:02:03'};
    const dir = join(f.root,'.task-data');
    await writeFile(join(dir,'ssh-clusters.json'), JSON.stringify({version:2, hosts:[ref.host], minutes:0, paused:[ref.host]}));
    const before = f.app.getWorkspace();
    const draft = {...custom, id:'draft', name:'未保存的研究模板'};
    const check = (input:unknown) => f.post(resources.check.path, input);
    const unavailable = await check({...ref,profile:draft});
    expect(unavailable.status).toBe(200);
    expect(await unavailable.json()).toMatchObject({status:'unavailable',host:ref.host,jobId:ref.jobId});
    expect((await check({...ref,profile:{...draft,fieldRefs:['missing']}})).status).toBe(400);
    expect((await check({...ref,profile:draft,directory:'/outside'})).status).toBe(400);
    expect(f.app.getWorkspace()).toEqual(before);
  });
  it('exports the cached folder tree and saves advice scoped to its source directory', async () => {
    const f = await fixture();
    const dir = join(f.root, "GO sample");
    await mkdir(join(dir, 'run'), { recursive: true });
    await writeFile(join(dir, 'run/OUTCAR'), 'private content');
    await symlink(join(dir, 'run'), join(dir, 'shortcut'));
    const listing = '/api/storage/local';
    expect((await f.post(listing, { path: dir })).status).toBe(200);
    const query = '?path=' + encodeURIComponent(dir);
    const download = () => fetch(f.base + listing + '/tree' + query);
    const first = await (await download()).text();
    expect(first).toContain('[未读取]');
    const branches = listing + '/branches';
    expect((await f.post(branches, { root: dir, path: join(dir, 'shortcut') })).status).toBe(400);
    expect((await f.post(branches, { root: dir, path: f.root })).status).toBe(400);
    expect((await f.post(branches, { root: dir, path: join(dir, 'run') })).status).toBe(200);
    const snapshots = await (await f.get(branches + '?root=' + encodeURIComponent(dir))).json();
    expect(snapshots.map((item: {path:string}) => item.path)).toEqual([dir, join(dir, 'run')]);
    expect(await (await f.get(listing)).json()).toHaveLength(1);
    const file = await download();
    expect(file.headers.get('content-disposition')).toContain('attachment');
    const tree = (await file.text()).trimEnd();
    expect(tree).toContain('OUTCAR');
    expect(tree).toContain('[软链接]');
    expect(tree).not.toContain('private content');
    expect(tree).not.toContain(f.root);
    const advice = listing + '/advice' + query;
    expect((await f.post(advice, { assistant: 'Codex', tree: first })).status).toBe(409);
    expect((await f.post(advice, { assistant: 'Codex', tree })).status).toBe(409);
    await f.post('/api/v1/assistant-preference', { selection:{id:'codex'} });
    expect((await f.post(advice, { assistant: 'Codex', tree })).status).toBe(200);
    await vi.waitFor(async () => {
      expect(await (await f.get(advice)).json()).toMatchObject({ running: false, advice: { assistant: 'Codex', tree } });
    }, { timeout: 5000 });
    expect((await f.post(advice, { assistant: 'Claude Code', tree, text: '保留运行目录，理由是输出依赖原始输入。' })).status).toBe(200);
    expect((await (await f.get(advice)).json()).advice.assistant).toBe('Claude Code');
    expect((await (await f.get(listing + '/advice?path=' + encodeURIComponent(join(dir,'run')))).json()).advice).toBeNull();
    expect(await readFile(join(dir, 'run/OUTCAR'), 'utf8')).toBe('private content');
  });
  it('includes ancestor goals, inherited prerequisite results and explicit truncation limits in Codex context', () => {
    const timestamp = new Date().toISOString();
    const task = (id: string, parentId: string | null, status: 'todo' | 'done' = 'todo') => ({ id, parentId, title: id, description: '目标说明', status, position: { x: 0, y: 0 }, collapsed: false, notes: '', createdAt: timestamp, updatedAt: timestamp });
    const w: Workspace = { schemaVersion: 1, revision: 1, name: '研究目标', tasks: [task('study', null), task('preparation', 'study'), task('prepared-leaf', 'preparation', 'done'), task('group', 'study'), task('target', 'group')],
      dependencies: [{ id: 'd', source: 'preparation', target: 'group' }],
      runs: [{ id: 'run1', taskId: 'prepared-leaf', mode: 'execute', status: 'succeeded', startedAt: timestamp, finishedAt: timestamp, output: '优化结构文件已经产生，尚需科学审核。' }], updatedAt: timestamp };
    const context = buildTaskContext(w, 'target');
    expect(context.ancestors.map(t => t.id)).toEqual(['study', 'group']);
    expect(context.prerequisites[0].inherited).toBe(true);
    expect(context.prerequisites[0].effectiveStatus).toBe('done');
    expect(context.prerequisites[0].latestExecution?.outputSummary).toContain('优化结构文件');
    expect(context.prerequisites[0].latestExecution?.reviewedTaskStatus).toBe('done');
    w.tasks.find(t => t.id === 'target')!.notes = '超长研究笔记'.repeat(40000);
    w.runs[0].output = '超长结果'.repeat(40000);
    const bounded = buildTaskContext(w, 'target');
    expect(bounded.contextLimits.textTruncated).toBe(true);
    expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThan(90 * 1024);
  });

  it('rejects cross-site mutations and stale revisions without losing saved data', async () => {
    const f = await fixture();
    const initial = f.app.getWorkspace();
    expect((await f.get('/api/health')).status).toBe(200);
    const input = { expectedRevision: initial.revision, operation: { type: 'renameWorkspace', name: '我的计算研究' } };
    expect((await fetch(f.base + '/api/mutate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) })).status).toBe(403);
    expect((await f.post('/api/mutate', input, { Origin: 'https://example.com' })).status).toBe(403);
    expect((await f.post('/api/mutate', input)).status).toBe(200);
    expect((await f.post('/api/mutate', input)).status).toBe(409);
    expect(JSON.parse(await readFile(join(f.root, '.task-data/workspace.json'), 'utf8')).name).toBe('我的计算研究');
    expect((await f.get('/task-server/server.ts')).status).toBe(404);
  });

  it('runs a real process transport, validates a proposal and applies it only on request', async () => {
    const f = await fixture(); const task = await f.add();
    const runtime = await (await f.get('/api/runtime')).json();
    expect(runtime.codex.loggedIn).toBe(true);
    const response = await f.post('/api/codex', { taskId: task.id, mode: 'plan' });
    expect(response.status).toBe(202);
    const { runId } = await response.json();
    await vi.waitFor(() => expect(f.app.getWorkspace().runs.find(r => r.id === runId)?.status).toBe('succeeded'), { timeout: 5000 });
    let state = f.app.getWorkspace();
    expect(state.tasks.filter(t => t.parentId === task.id)).toHaveLength(0);
    expect(state.runs.find(r => r.id === runId)?.plan).toHaveLength(2);
    const args = JSON.parse(await readFile(join(f.root, '.task-data/runs', runId, 'received-args.json'), 'utf8'));
    expect(args).toContain('--ignore-user-config'); expect(args).toContain('read-only');
    expect(args).toContain('approval_policy="never"');
    expect((await f.post('/api/mutate', { expectedRevision: state.revision, operation: { type: 'applyPlan', runId } })).status).toBe(200);
    state = f.app.getWorkspace();
    expect(state.tasks.filter(t => t.parentId === task.id)).toHaveLength(2);
    expect(state.runs.find(r => r.id === runId)?.applied).toBe(true);
  });

  it('rejects malformed plan cycles without changing the task tree', async () => {
    const f = await fixture({ invalidPlan: true }); const task = await f.add();
    const { runId } = await (await f.post('/api/codex', { taskId: task.id, mode: 'plan' })).json();
    await vi.waitFor(() => expect(f.app.getWorkspace().runs.find(r => r.id === runId)?.status).toBe('failed'), { timeout: 5000 });
    expect(f.app.getWorkspace().tasks.filter(t => t.parentId === task.id)).toHaveLength(0);
  });

  it('keeps task completion separate from successful local execution and serves only contained artifacts', async () => {
    const f = await fixture(); const task = await f.add();
    const { runId } = await (await f.post('/api/codex', { taskId: task.id, mode: 'execute' })).json();
    await vi.waitFor(() => expect(f.app.getWorkspace().runs.find(r => r.id === runId)?.status).toBe('succeeded'), { timeout: 5000 });
    expect(f.app.getWorkspace().tasks.find(t => t.id === task.id)?.status).toBe('todo');
    const listing = await (await f.get(`/api/runs/${runId}/files`)).json();
    expect(listing.files.some((f: any) => f.path === 'result.md')).toBe(true);
    expect((await f.get(`/api/runs/${runId}/file?path=result.md`)).status).toBe(200);
    expect((await f.get(`/api/runs/${runId}/file?path=../../workspace.json`)).status).toBe(400);
    await symlink(join(f.root, '.task-data/workspace.json'), join(f.root, '.task-data/runs', runId, 'escape.json'));
    expect((await f.get(`/api/runs/${runId}/file?path=escape.json`)).status).toBe(403);
  });

  it('cancels an active process and protects the running snapshot from structural edits', async () => {
    const f = await fixture({ slow: true }); const task = await f.add();
    const { runId } = await (await f.post('/api/codex', { taskId: task.id, mode: 'execute' })).json();
    expect((await f.post('/api/mutate', { expectedRevision: f.app.getWorkspace().revision, operation: { type: 'deleteTask', id: task.id } })).status).toBe(409);
    expect((await f.post(`/api/runs/${runId}/cancel`, {})).status).toBe(200);
    expect(f.app.getWorkspace().runs.find(r => r.id === runId)?.status).toBe('cancelled');
    expect(f.app.getWorkspace().tasks.find(t => t.id === task.id)?.status).toBe('todo');
  });

  it('backs up before import, validates unknown input, and never resumes imported runs', async () => {
    const f = await fixture(); const initial = f.app.getWorkspace();
    expect((await f.post('/api/import', { workspace: { schemaVersion: 500 } })).status).toBe(400);
    expect(f.app.getWorkspace().revision).toBe(initial.revision);
    const imported = structuredClone(initial);
    imported.runs.push({ id: 'historical', taskId: imported.tasks[0].id, mode: 'plan', status: 'running', startedAt: new Date().toISOString(), output: '', directory: '/private/files' });
    expect((await f.post('/api/import', { workspace: imported })).status).toBe(200);
    const saved = f.app.getWorkspace();
    expect(saved.runs.at(-1)?.status).toBe('failed'); expect(saved.runs.at(-1)?.directory).toBeUndefined();
    expect((await readdir(join(f.root, '.task-data'))).some(name => name.startsWith('backup-'))).toBe(true);
  });
});
