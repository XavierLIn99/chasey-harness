// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTaskServer } from '../task-server/server';

async function fixture(root: string, modelFetch?: typeof fetch) {
  const app = await createTaskServer({ root, modelFetch });
  await new Promise<void>(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + (app.server.address() as {port:number}).port;
  const get = (p: string) => fetch(base + p).then(r => r.json());
  const post = (p: string, body: unknown, extra = {}) => fetch(base + p, {
    method:'POST', headers: { 'Content-Type':'application/json', 'X-Chasey-Client':'task-canvas', ...extra }, body:JSON.stringify(body),
  });
  const tasks = app.getWorkspace().tasks;
  const task = tasks.find(t => !tasks.some(child => child.parentId === t.id) && t.status === 'todo')!;
  return { app, get, post, base, task };
}
test('API and a real MCP transport share task context, draft versions, idempotent proposals and canvas review', async () => {
  const root = await mkdtemp(join(tmpdir(),'chasey-collab-'));
  const f = await fixture(root);
  const client = new Client({ name:'collaboration-check', version:'1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(f.base + '/mcp')));
    expect((await client.listTools()).tools.map(t => t.name)).toEqual(expect.arrayContaining(['get_task','list_tasks','propose_subtasks','save_draft']));
    const mcp = async (name: string, args: Record<string,unknown>) => {
      const result = await client.callTool({ name, arguments:args });
      expect(result.isError).toBeFalsy();
      return JSON.parse((result.content as {text:string}[])[0].text);
    };
    expect(await mcp('list_tasks',{})).toEqual(await f.get('/api/v1/tasks'));
    const taskId = f.task.id, base = '/api/v1/tasks/' + taskId;
    const before = f.app.getWorkspace();
    const draft = await mcp('save_draft',{ taskId,text:'结果草稿' });
    expect((await f.get(base)).latestDraft).toMatchObject({id:draft.runId,text:'结果草稿'});
    const external = await fetch(f.base + base + '/drafts', { method:'POST',headers:{'Content-Type':'application/json'},body:'{"text":"第二版"}' });
    expect(external.status).toBe(200);
    expect((await mcp('get_task',{taskId})).latestDraft.text).toBe('第二版');
    const plan = [{id:'a', title:'第一步', description:'检查原始数据', dependsOn:[]}];
    const [a,b] = await Promise.all([1,2].map(()=>mcp('propose_subtasks',{taskId,tasks:plan})));
    expect(a).toEqual(b);
    expect(f.app.getWorkspace().tasks).toEqual(before.tasks);
    expect(f.app.getWorkspace().runs.length).toBe(before.runs.length+3);
    const bad = await f.post(base + '/plans',{tasks:[{...plan[0],dependsOn:['a']}]});
    expect(bad.status).toBe(400);
    expect((await f.post(base+'/drafts',{text:'third'},{Origin:'https://elsewhere.example'})).status).toBe(403);
    expect((await f.post('/mcp',{}, {Origin:'https://elsewhere.example'})).status).toBe(403);
    expect((await f.post('/api/mutate',{expectedRevision:f.app.getWorkspace().revision,operation:{type:'applyPlan',runId:a.runId}})).status).toBe(200);
    expect((await mcp('get_task',{taskId})).latestPlan.applied).toBe(true);
    expect((await mcp('propose_subtasks',{taskId,tasks:plan})).applied).toBe(true);
    expect((await f.get(base)).children).toHaveLength(1);
    expect((await client.callTool({name:'get_task',arguments:{taskId:'missing'}})).isError).toBe(true);
  } finally { await client.close(); await f.app.shutdown(); await rm(root,{recursive:true,force:true}); }
});

test('model connections stay private, choose the expected upstream and persist outputs across restarts', async () => {
  const root = await mkdtemp(join(tmpdir(),'chasey-model-api-'));
  const upstream = vi.fn<typeof fetch>();
  let f = await fixture(root,upstream);
  try {
    const plan = {tasks:[{id:'a',title:'检查数据',description:'',dependsOn:[]}]};
    const generate = (id: string, mode: string) => f.post('/api/models/generate',{id,mode,taskId:f.task.id,instruction:'写一段简短摘要'});
    for (const [id,host] of [['deepseek','api.deepseek.com'],['kimi','api.moonshot.ai'],['kimi-cn','api.moonshot.cn']]) {
      const key = 'private-fixture-' + id;
      const model = 'test-model';
      const config = await f.post('/api/model-connections',{id,key,model});
      expect(config.status).toBe(200); expect(await config.text()).not.toContain(key);
      const file = join(root,'.task-data','model-' + id + '.json');
      expect((await stat(file)).mode & 0o777).toBe(0o600);
      upstream.mockResolvedValueOnce(Response.json({choices:[{message:{content:'草稿 '+id}}]}));
      const answer = await generate(id,'draft'); expect(answer.status).toBe(200);
      const [url,init] = upstream.mock.calls.at(-1)!;
      expect(new URL(String(url)).hostname).toBe(host);
      expect((init!.headers as Record<string,string>).Authorization).toBe('Bearer '+key);
      expect(init!.body).not.toContain(key); expect(init!.body).toContain(f.task.title);
      expect(f.app.getWorkspace().runs.at(-1)).toMatchObject({model,mode:'draft',output:'草稿 '+id});
      expect(JSON.stringify(await f.get('/api/export'))).not.toContain(key);
    }
    upstream.mockResolvedValueOnce(Response.json({choices:[{message:{content:JSON.stringify(plan)}}]}));
    expect((await generate('deepseek','plan')).status).toBe(200);
    expect(f.app.getWorkspace().runs.at(-1)?.plan).toEqual(plan.tasks);
    upstream.mockResolvedValueOnce(new Response('private-upstream-text',{status:401}));
    const failure = await generate('deepseek','draft'); expect(failure.ok).toBe(false); expect(await failure.text()).not.toContain('private-upstream-text');
    await f.app.shutdown(); f = await fixture(root,upstream);
    expect((await f.get('/api/model-connections')).every((row:{configured:boolean})=>row.configured)).toBe(true);
    expect(f.app.getWorkspace().runs.some(r=>r.source==='DeepSeek' && r.mode==='plan')).toBe(true);
    expect((await f.post('/api/model-connections/remove',{id:'kimi'})).status).toBe(200);
    await expect(readFile(join(root,'.task-data','model-kimi.json'))).rejects.toMatchObject({code:'ENOENT'});
    expect((await generate('kimi','draft')).ok).toBe(false);
  } finally { await f.app.shutdown(); await rm(root,{recursive:true,force:true}); }
});
