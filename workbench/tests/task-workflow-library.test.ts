// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workflowLibrary, WorkflowConflictError } from '../task-server/workflow-library';
import { previewChatBytes, type WorkflowDraft, type WorkflowEntry, type WorkflowPreview, type WorkflowSessionList } from '../src/tasks/workflow-library';

const paths:string[]=[];
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'chasey-workflow-'));paths.push(root);
  return {root,lib:workflowLibrary(join(root,'data'),root)};
}
afterEach(async()=>{await Promise.all(paths.splice(0).map(p=>rm(p,{recursive:true,force:true})));});

describe('evidence library',()=>{
  it('lists imported chats separately and reads the preserved messages after the original backup is disconnected',async()=>{
    const {root,lib}=await fixture();
    const folder=join(root,'data','chat-backups','openclaw','c'.repeat(64));
    await mkdir(folder,{recursive:true});
    const contents=JSON.stringify({role:'user',content:'选出结构。'})+'\n'+JSON.stringify({role:'assistant',content:'检查该帧的能量。'})+'\n';
    await writeFile(join(folder,'messages.jsonl'),contents);
    await writeFile(join(folder,'meta.json'),JSON.stringify({name:'组会资料.json',bytes:Buffer.byteLength(contents),modifiedAt:'2026-11-30T12:00:00Z',messageCount:2}));
    const localDir=join(root,'.codex','sessions');
    await mkdir(localDir,{recursive:true});
    await writeFile(join(localDir,'rollout-x.jsonl'),contents);
    const [saved,other,live,all]=await Promise.all([
      {collection:'backups',source:'openclaw'}, {collection:'backups',source:'codex'}, {collection:'local'}, {},
    ].map(q=>lib.handle('sessions',q) as Promise<WorkflowSessionList>));
    expect([saved.total,other.total,live.total,all.total]).toEqual([1,0,1,2]);
    const record=saved.items[0];
    expect(record).toMatchObject({id:'backup/openclaw/'+'c'.repeat(64),name:'组会资料.json',origin:'backup',messageCount:2});
    expect(JSON.stringify(saved)).not.toContain('选出结构');
    const reopened=workflowLibrary(join(root,'data'),root);
    const page=await reopened.handle('preview',{sessionId:record.id,limit:1}) as WorkflowPreview;
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({source:'openclaw',title:'组会资料.json',excerpt:'选出结构。'});
    const next=await reopened.handle('preview',{sessionId:record.id,offset:page.nextOffset}) as WorkflowPreview;
    expect(next.items.map(x=>x.excerpt)).toEqual(['检查该帧的能量。']);
    await expect(reopened.handle('preview',{sessionId:'backup/openclaw/../../outside'})).rejects.toThrow();
    await rm(join(folder,'messages.jsonl'));
    await symlink(join(localDir,'rollout-x.jsonl'),join(folder,'messages.jsonl'));
    await expect(reopened.handle('preview',{sessionId:record.id})).rejects.toThrow();
  });
  it('lists genuine stores as metadata and pages selected Codex turns without revealing tools or system data',async()=>{
    const {root,lib}=await fixture();
    const dir=join(root,'.codex','sessions','2026','12');await mkdir(dir,{recursive:true});
    const claw=join(root,'.openclaw','agents','work','sessions');await mkdir(claw,{recursive:true});
    await writeFile(join(claw,'sessions.json'),'{"credentials":"never display"}');
    await writeFile(join(claw,'dm.jsonl'),JSON.stringify({type:'message',message:{role:'user',content:[{type:'text',text:'运行计算。'}]}}));
    const rows=[
      {type:'session_meta',payload:{text:'private metadata'}},
      {type:'response_item',payload:{type:'message',role:'developer',content:[{type:'input_text',text:'private tooling'}]}},
      {type:'event_msg',payload:{type:'user_message',message:'准备结构。'}},
      {type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'准备结构。'}]}},
      {type:'response_item',payload:{type:'function_call_output',role:'assistant',text:'secret output'}},
      {type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:'1. 生成输入文件。\n2. 检查力阈值。'}]}},
    ];
    const file=join(dir,'rollout-a.jsonl');
    await writeFile(file,rows.map(x=>JSON.stringify(x)).join('\n')+'\n');
    const sessions=await lib.handle('sessions',{}) as WorkflowSessionList;
    expect(sessions.total).toBe(2);
    const codex=sessions.items.find(i=>i.source==='codex')!;
    expect(codex.id).toBe('codex/sessions/2026/12/rollout-a.jsonl');
    expect(JSON.stringify(sessions)).not.toContain('准备结构');
    const preview=await lib.handle('preview',{sessionId:codex.id}) as WorkflowPreview;
    expect(preview.items.map(x=>x.role)).toEqual(['user','assistant']);
    expect(preview.skipped).toBe(4);
    const first=await lib.handle('preview',{sessionId:codex.id,limit:1}) as WorkflowPreview;
    const second=await lib.handle('preview',{sessionId:codex.id,offset:first.nextOffset,limit:1}) as WorkflowPreview;
    expect(second.items.map(x=>x.role)).toEqual(['assistant']);
    expect(JSON.stringify(preview)).not.toContain('secret output');
    await expect(lib.handle('preview',{sessionId:'codex/sessions/../../etc/file.jsonl'})).rejects.toThrow();
    await symlink(join(claw,'dm.jsonl'),join(dir,'cross.jsonl'));
    await expect(lib.handle('preview',{sessionId:'codex/sessions/2026/12/cross.jsonl'})).rejects.toThrow();
    const imported=await lib.handle('preview',{source:'openclaw',name:'backup.json',content:JSON.stringify({messages:[
      {role:'assistant',content:[{type:'thinking',text:'hidden'},{type:'text',text:'运行 GO。'}]},
      {role:'tool',content:'private'},{role:'user',content:'检查结果。'},
    ]}),limit:1}) as WorkflowPreview;
    expect(imported.items).toHaveLength(1);
    expect(imported.items[0]).toMatchObject({excerpt:'运行 GO。',locator:'backup.json#record=1'});
    expect(imported.nextOffset).toBe(1);
  });
  it('preserves exact UTF-8 record offsets and progresses past a multi-megabyte tool record',async()=>{
    const large=JSON.stringify({type:'tool',data:'x'.repeat(5*1024*1024)});
    const first=JSON.stringify({role:'user',content:'读取 α 帧。'});
    const last=JSON.stringify({role:'assistant',content:'导出至 CIF。'});
    const bytes=Buffer.from(first+'\n'+large+'\n'+last);
    const store={source:'openclaw' as const,name:'a.jsonl',location:'backup/a.jsonl',size:bytes.length,
      read:async(a:number,b:number)=>bytes.subarray(a,b)};
    let offset=0;const found=[];
    for(let i=0;i<7;i++){
      const page=await previewChatBytes(store,offset,1);found.push(...page.items);
      if(page.nextOffset===null)break;
      expect(page.nextOffset).toBeGreaterThan(offset);offset=page.nextOffset;
    }
    expect(found.map(m=>m.excerpt)).toEqual(['读取 α 帧。','导出至 CIF。']);
    expect(found[1].locator).toBe('backup/a.jsonl#byte='+Buffer.byteLength(first+'\n'+large+'\n'));
  });
  it('extracts and edits candidates, keeps reviewed historical versions immutable under concurrency, and exports the last reviewed version with provenance',async()=>{
    const {root,lib}=await fixture();
    const evidence=[{source:'literature',title:'Relaxation method',locator:'https://doi.org/10.1234/example',excerpt:'1. Prepare the starting geometry.\n2. Run the calculation.\n3. Verify the force tolerance.'}];
    const draft=await lib.handle('extract',{evidence}) as WorkflowDraft;
    expect(draft.steps.join('\n')).toContain('Prepare the starting geometry');
    expect(draft.checks.join('\n')).toContain('Verify the force tolerance');
    expect(await lib.state()).toEqual({workflows:[]});
    const v1=await lib.handle('save',{expectedVersion:0,draft,status:'draft'}) as WorkflowEntry;
    expect(await lib.exportVerified()).toBe('');
    const v2=await lib.handle('save',{id:v1.id,expectedVersion:1,draft:{...draft,title:'Reviewed relaxation'},status:'verified',note:'checked fixture'}) as WorkflowEntry;
    const file=join(root,'data','workflow-library',v1.id,'000000002.json');
    const fixed=await readFile(file,'utf8');
    const update={id:v1.id,expectedVersion:2,draft:{...draft,title:'New candidate'},status:'draft'};
    const concurrent=await Promise.allSettled([lib.handle('save',update),lib.handle('save',update)]);
    expect(concurrent.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    const conflict=concurrent.find(r=>r.status==='rejected') as PromiseRejectedResult;
    expect(conflict.reason).toBeInstanceOf(WorkflowConflictError);
    const reopened=workflowLibrary(join(root,'data'),root);
    expect((await reopened.state()).workflows[0].versions.map(v=>v.version)).toEqual([1,2,3]);
    const dataset=JSON.parse((await reopened.exportVerified()).trim());
    expect(dataset).toMatchObject({id:v2.id,version:2,title:'Reviewed relaxation',provenance:[{source:'literature',locator:evidence[0].locator}]});
    expect(dataset.provenance[0].excerpt).toBeUndefined();
    expect(await readFile(file,'utf8')).toBe(fixed);
    await expect(lib.handle('save',{...update,expectedVersion:3,status:'verified',draft:{...draft,steps:[]}})).rejects.toThrow();
  });
  it('pairs only the selected source excerpts with their matching reviewed output',async()=>{
    const {lib}=await fixture();
    const log=JSON.stringify({messages:[
      {role:'user',content:'UNSELECTED_PRIVATE_TURN'},
      {role:'assistant',content:[{type:'thinking',text:'PRIVATE_REASONING'},{type:'text',text:'第 1 步：读取 POSCAR。\n第 2 步：核对原子顺序。'}]},
    ]});
    const preview=await lib.handle('preview',{name:'source.json',source:'openclaw',content:log}) as WorkflowPreview;
    const selected=preview.items[1];
    const paper={source:'literature' as const,title:'Method',locator:'DOI fixture p.2',excerpt:'Check the final units.'};
    const draft={kind:'workflow' as const,title:'结构检查',purpose:'核对结构文件',steps:['读取 POSCAR'],checks:['核对原子顺序与单位'],evidence:[selected,paper]};
    const saved=await lib.handle('save',{expectedVersion:0,status:'verified',draft}) as WorkflowEntry;
    await lib.handle('save',{id:saved.id,expectedVersion:1,status:'draft',draft:{...draft,title:'UNREVIEWED_NEW_OUTPUT',evidence:[preview.items[0]]}});
    const raw=await lib.exportVerified(true);
    const records=raw.trim().split('\n').map(s=>JSON.parse(s));
    expect(records).toEqual([{format:'chasey.workflow-pair.v1',id:saved.id,version:1,
      input:{evidence:[selected,paper]},output:{kind:draft.kind,title:draft.title,purpose:draft.purpose,steps:draft.steps,checks:draft.checks}}]);
    expect(records[0].input.evidence[0].excerpt).toBe('第 1 步：读取 POSCAR。\n第 2 步：核对原子顺序。');
    expect(raw).not.toMatch(/UNSELECTED_PRIVATE_TURN|PRIVATE_REASONING|UNREVIEWED_NEW_OUTPUT/);
    expect(await lib.exportVerified()).not.toContain('第 1 步：读取 POSCAR。');
  });
});
