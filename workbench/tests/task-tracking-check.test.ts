// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clusterRegistry } from '../task-server/clusters';
import { buildInspection, parseInspection } from '../task-server/cluster-inspection';
import { checkTrackingDraft } from '../task-server/tracking-check';
import type { TrackingProfile } from '../src/tasks/tracking';

const ref = {host:'test-hpc', jobId:'105', submittedAt:'2026-01-25T12:00:00'};
const profile:TrackingProfile = {id:'draft01', name:'草稿', metrics:['energy'], fields:[
  {id:'gap', name:'带隙', unit:'eV', kind:'number', source:{file:'slurm-%j.out',selector:'gap',format:'text'}},
  {id:'absent', name:'缺失', unit:'', kind:'number', source:{file:'missing.json',selector:'missing',format:'json'}},
  {id:'bad', name:'错误类型', unit:'', kind:'number', source:{file:'results.json',selector:'gap',format:'json'}},
  {id:'other', name:'错误路径', unit:'', kind:'number', source:{file:'results.json',selector:'missing.gap',format:'json'}},
  {id:'note', name:'说明', unit:'', kind:'text'},
]};

test('draft reads only the selected live Slurm identity and directory, with provenance and no cached changes', async () => {
  const root = await mkdtemp(join(tmpdir(),'chasey-draft-'));
  const data = join(root,'data'), dir = join(root,"run ' test");
  await Promise.all([mkdir(data),mkdir(dir)]);
  const job = {id:ref.jobId, submittedAt:ref.submittedAt, directory:dir, state:'RUNNING'};
  const file = join(data,'cluster-check-'+ref.host+'.json');
  const initial = JSON.stringify({scheduler:'Slurm',connected:true,jobs:{sample:[job],total:1},checkedAt:new Date().toISOString()});
  const resultRow = (id:string, state='RUNNING', submit=ref.submittedAt, directory=dir) =>
    [id,state,'test','account',directory,'2026-01-25T12:01:00',submit].join('\x1f');
  const others = Array.from({length:13},(_,i)=>resultRow(String(900+i),'PENDING',ref.submittedAt,dir+' other'));
  let rows = [...others,resultRow(ref.jobId)];
  const registry = clusterRegistry(data, async (_id,_signal,_path,rules)=>{
    const stdout = execFileSync('/bin/bash',['-s'],{encoding:'utf8', input:buildInspection(rules),
      env:{...process.env,PATH:root+':'+process.env.PATH, QUEUE:rows.join('\n')}});
    const sample = parseInspection(stdout,rules);
    expect(sample.jobs?.sample.every(j=>j.id===ref.jobId)).toBe(true);
    return sample;
  },async()=>({aliases:[ref.host], includes:false}));
  try {
    await Promise.all([
      writeFile(file,initial),
      writeFile(join(data,'ssh-clusters.json'),JSON.stringify({version:2,hosts:[ref.host],paused:[],minutes:0})),
      writeFile(join(root,'squeue'),'#!/bin/sh\nprintf "%s\\n" "$QUEUE"\n',{mode:0o700}),
      writeFile(join(dir,'slurm-105.out'),'gap = 0\n'),
      writeFile(join(dir,'results.json'),'{"gap":"unavailable"}'),
      writeFile(join(dir,'OUTCAR'),'vasp.6.2\nexecuted on Linux date 2026.01.25 12:01:01\n'),
      writeFile(join(dir,'OSZICAR'),' 3 F= -4 E0= -4.5\n'),
    ]);
    const check = () => checkTrackingDraft(registry,ref,profile);
    const read = await check();
    expect(read).toMatchObject({status:'checked', directory:dir, state:'RUNNING',items:[
      {id:'energy',source:'vasp',file:'OSZICAR',value:-4.5,unit:'eV',status:'read'},
      {id:'gap',source:'file',file:'slurm-105.out',selector:'gap',value:0,status:'read'},
      {id:'absent',status:'missing',issue:expect.stringContaining('未找到')},
      {id:'bad',status:'missing',issue:expect.stringContaining('类型或格式不匹配')},
      {id:'other',status:'missing',issue:expect.stringContaining('字段路径')},
      {id:'note',source:'manual',status:'manual'},
    ]});
    rows = [resultRow(ref.jobId,'RUNNING','2026-01-25T12:00:01')];
    expect(await check()).toMatchObject({status:'unavailable',issue:expect.stringContaining('另一批次')});
    rows = [resultRow(ref.jobId,'RUNNING',ref.submittedAt,root)];
    expect(await check()).toMatchObject({status:'unavailable',issue:expect.stringContaining('目录已变更')});
    rows = [resultRow(ref.jobId,'PENDING')];
    expect(await check()).toMatchObject({status:'unavailable',state:'PENDING'});
    rows = [resultRow(ref.jobId),...others,resultRow('777')];
    const shared = await check();
    expect(shared.issue).toContain('共用此目录');
    expect(shared.items.every(i=>i.value===undefined)).toBe(true);
    await registry.configure({id:ref.host,paused:true});
    expect((await check()).issue).toContain('已暂停');
    expect(await readFile(file,'utf8')).toBe(initial);
  } finally { await registry.stop(); await rm(root,{recursive:true,force:true}); }
});

test('pausing a host cancels a draft probe and preserves the queue snapshot', async () => {
  const root = await mkdtemp(join(tmpdir(),'chasey-draft-pause-'));
  const file = join(root,'cluster-check-'+ref.host+'.json');
  const initial = JSON.stringify({scheduler:'Slurm',connected:true,jobs:{total:1,sample:[
    {id:ref.jobId, submittedAt:ref.submittedAt,directory:'/a',state:'RUNNING'},
  ]}});
  const seen = vi.fn();
  const registry = clusterRegistry(root,async (_id,signal)=>{
    seen();
    return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('已取消')),{once:true}));
  }, async()=>({aliases:[ref.host],includes:false}));
  try {
    await writeFile(file,initial);
    await writeFile(join(root,'ssh-clusters.json'),JSON.stringify({version:2,hosts:[ref.host],paused:[],minutes:0}));
    const running = checkTrackingDraft(registry,ref,profile);
    await vi.waitFor(()=>expect(seen).toHaveBeenCalledOnce());
    await registry.configure({id:ref.host,paused:true});
    expect(await running).toMatchObject({status:'unavailable',issue:'已取消'});
    expect(await readFile(file,'utf8')).toBe(initial);
  } finally { await registry.stop(); await rm(root,{recursive:true,force:true}); }
});
