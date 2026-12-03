import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, mkdir, open, readdir, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { chatBackups } from './chat-backups.js';
import { createWorkflowDreams } from './workflow-dreams.js';
import { maxChatJsonBytes, maxEvidenceCount, maxExcerptLength, previewChatBytes, workflowRefSchema } from '../src/tasks/workflow-library.js';
import type {
  ChatSource, WorkflowDraft, WorkflowEntry, WorkflowEvidence, WorkflowKind, WorkflowSession, WorkflowSessionList,
  WorkflowState, WorkflowVersion, CatalogItem,
} from '../src/tasks/workflow-library.js';

const text = (max:number) => z.string().trim().min(1).max(max);
const chatSource=z.enum(['codex','openclaw']);
const kindSchema=z.enum(['workflow','tool']);
const evidenceSchema=z.object({
  source:z.enum(['codex','openclaw','literature']), title:text(320), locator:text(2048),
  excerpt:text(maxExcerptLength), role:z.enum(['user','assistant']).optional(),
}).strict();
const evidenceList=z.array(evidenceSchema).min(1,'请至少选择一条来源材料。').max(maxEvidenceCount);
const draftSchema=z.object({
  kind:kindSchema,title:text(160),purpose:z.string().trim().max(4000),
  steps:z.array(text(3000)).max(80), checks:z.array(text(2000)).max(80), evidence:z.array(evidenceSchema).max(maxEvidenceCount),
  stepTools:z.array(z.array(workflowRefSchema).max(32)).max(80).optional(),
}).strict();
const saveSchema=z.object({
  id:z.string().uuid().optional(),expectedVersion:z.number().int().nonnegative(),
  status:z.enum(['draft','verified']),note:z.string().trim().max(2000).optional(),draft:draftSchema,
}).strict();
const pageSchema=z.object({offset:z.number().int().nonnegative().default(0),limit:z.number().int().min(1).max(100).default(40)});
const datasetFormat='chasey.workflow.v1';

function cleanListLine(line:string) {
  return line.trim().replace(/^(?:(?:[-*+]|\d{1,3}[.)、]|[一二三四五六七八九十]+[、.])\s*)+/,'').trim();
}
function extractDraft(evidence:WorkflowEvidence[],kind:WorkflowKind):WorkflowDraft {
  const steps:string[]=[],checks:string[]=[];
  const seen=new Set<string>();
  const verbs=/(?:准备|提取|生成|构建|构造|设置|输入|读取|选择|创建|运行|执行|提交|打开|导出|写入|读取|安装|计算|优化|保存|固定|检查|核对|验证|比较|测试|旋转|绘制|分析|使用|采用|首先|然后|最后|(?:^|\s)(?:add|align|apply|build|calculate|check|choose|collect|compare|compute|convert|copy|create|download|export|extract|generate|install|load|make|measure|obtain|optimize|parse|plot|prepare|read|record|relax|run|sample|save|select|set|store|submit|test|use|validate|verify|write)\b)/i;
  const acceptance=/(?:验收|收敛(?:到|标准|阈值|时|判据)|确保|确认|核对|验证|判定|比对|检查|自检|误差.{0,14}(?:小于|低于)|通过.{0,10}测试|\b(?:verify|validate|ensure|check(?: that)?|assert|tests? passed|acceptance|convergence criterion|tolerance)\b)/i;
  const commands=/^(?:[$%]\s+|(?:python[23]?|pip[23]?|conda|ssh|scp|rsync|sbatch|squeue|qstat|vasp_std|mpirun|pw\.x|ase|phonopy|pytest|cmake|make|git|npm|codex)\s)/;
  const add=(arr:string[],s:string,n:number)=>{
    s=s.slice(0,n).trim();
    if(s && !seen.has(s) && arr.length<40){seen.add(s);arr.push(s);}
  };
  const ordered=[...evidence].sort((a,b)=>Number(a.role==='user')-Number(b.role==='user'));
  for(const ev of ordered) {
    const excerpt=ev.excerpt.replace(/\r\n/g,'\n');
    for(const block of excerpt.split(/(^\s*\x60\x60\x60[^\n]*\n[\s\S]*?^\s*\x60\x60\x60[ \t]*$)/m)) {
      if (/^\s*\x60\x60\x60/.test(block)) {
        const snippet=block.trim();
        if(snippet.endsWith('\x60\x60\x60') && snippet.length<=3000) add(steps,snippet,3000);
        continue;
      }
      for(const line of block.split(/^\s*\x60\x60\x60/m,1)[0].split(/\n|(?<=[。；！？])\s*|(?<=[.!?])\s+(?=[A-Z])/)) {
        const trimmed=line.trim();
        const cleaned=cleanListLine(trimmed);
        if(cleaned.length<2 || /^#{1,6}\s/.test(cleaned) || /[?？]$/.test(cleaned)) continue;
        if(acceptance.test(cleaned)) add(checks,cleaned,2000);
        else if(commands.test(cleaned) || verbs.test(cleaned) || cleaned!==trimmed) add(steps,cleaned,3000);
      }
    }
  }
  const question=evidence.find(e=>e.role==='user')?.excerpt;
  const head=evidence.map(e=>e.excerpt.match(/^#{1,3}\s+(.{2,140})$/m)?.[1]).find(Boolean);
  const purpose=(question ?? evidence[0].excerpt).split(/\n/).find(line=>line.trim())?.trim() ?? '';
  const title=(head || (evidence[0].source==='literature' ? evidence[0].title : undefined) || purpose || (kind==='tool'?'新工具':'新流程'))
    .replace(/^[#\s]+/,'').slice(0,100);
  return {kind,title,purpose:purpose.slice(0,1500),steps,checks,evidence};
}

export class WorkflowConflictError extends Error {}
const isMissing=(e:unknown)=>(e as NodeJS.ErrnoException)?.code==='ENOENT';
interface SourceLoc {source:ChatSource; root:string; path:string; name:string; id:string}
const isSessionFile=(name:string)=>/\.jsonl(?:\.(?:reset|deleted)\.[\w.:-]+)?$/i.test(name);

export function workflowLibrary(dataDir:string, home=homedir()) {
  const libraryRoot=join(dataDir,'workflow-library');
  const backups=chatBackups(dataDir,home);
  const codexRoot=home===homedir() && process.env.CODEX_HOME ? resolve(process.env.CODEX_HOME) : join(home,'.codex');
  const clawAgents=join(home,'.openclaw','agents');
  const sessionRoot=(key:string)=>key==='sessions' || key==='archived_sessions' ? join(codexRoot,key) : null;
  const safePart=(part:string)=>!!part && part!=='.' && part!=='..' && !/[\\/\x00-\x1f]/.test(part);
  async function dirs(path:string) {
    try{return await readdir(path,{withFileTypes:true});}catch(e){if(isMissing(e))return [];throw e;}
  }
  async function sources():Promise<WorkflowSession[]> {
    const items:WorkflowSession[]=[];
    async function walk(source:ChatSource,root:string,prefix:string,path=root,depth=0):Promise<void> {
      for(const d of await dirs(path)) {
        if(!safePart(d.name) || d.name.startsWith('.'))continue;
        const child=join(path,d.name);
        if(d.isDirectory() && depth<5) await walk(source,root,prefix,child,depth+1);
        else if(d.isFile() && isSessionFile(d.name)) {
          const info=await stat(child).catch(e=>{if(isMissing(e))return undefined;throw e;});
          if(info)items.push({id:prefix+'/'+relative(root,child).split(sep).join('/'),name:d.name,source,bytes:info.size,modifiedAt:info.mtime.toISOString()});
        }
      }
    }
    await Promise.all(['sessions','archived_sessions'].map(key=>walk('codex',sessionRoot(key)!,'codex/'+key)));
    for(const d of await dirs(clawAgents)) {
      if(d.isDirectory() && safePart(d.name) && !d.name.startsWith('.'))await walk('openclaw',join(clawAgents,d.name,'sessions'),'openclaw/'+d.name);
    }
    return items.sort((a,b)=>b.modifiedAt.localeCompare(a.modifiedAt) || a.id.localeCompare(b.id));
  }
  function loc(id:string):SourceLoc {
    const [source,key,...parts]=id.split('/');
    if(!safePart(key ?? '') || !parts.length || parts.some(p=>!safePart(p)||p.startsWith('.')) || !isSessionFile(parts[parts.length-1]))throw Error('会话标识无效。');
    const root=source==='codex' ? sessionRoot(key) : source==='openclaw' && !key.startsWith('.') ? join(clawAgents,key,'sessions') : null;
    if(!root)throw Error('会话来源无效。');
    return {source:source as ChatSource,root,path:join(root,...parts),name:parts[parts.length-1],id};
  }
  async function previewSession(id:string,offset:number,limit:number) {
    let path:string, name:string, source:ChatSource;
    const imported=id.startsWith('backup/');
    if(imported) {
      const row=await backups.session(id);
      const {folder}=await backups.location(id);
      path=join(folder,'messages.jsonl'); name=row.name; source=row.source;
    } else {
      const file=loc(id);
      const store=file.source==='codex' ? codexRoot : clawAgents;
      const base=await realpath(store), root=await realpath(file.root);
      path=await realpath(file.path); name=file.name; source=file.source;
      if(root!==join(base,relative(store,file.root)) || path!==join(root,relative(file.root,file.path)))
        throw Error('该会话不在原有记录目录中。');
    }
    const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const info=await handle.stat();
      if(!info.isFile())throw Error('请选择会话记录文件。');
      return await previewChatBytes({source,name,location:id,size:info.size,format:imported?'jsonl':undefined,
        read:async(from,to)=>{
          const out=Buffer.alloc(to-from);
          let used=0;
          while(used<out.length) {
            const {bytesRead}=await handle.read(out,used,out.length-used,from+used);
            if(!bytesRead)break;
            used+=bytesRead;
          }
          return out.subarray(0,used);
        },
      },offset,limit);
    } finally {await handle.close();}
  }
  const versionSchema=draftSchema.extend({version:z.number().int().positive(),createdAt:z.string().datetime(),status:saveSchema.shape.status,note:z.string()});
  async function history(id:string):Promise<WorkflowEntry> {
    const folder=join(libraryRoot,id);
    const files=(await dirs(folder)).filter(d=>d.isFile() && /^\d{9}\.json$/.test(d.name)).sort((a,b)=>a.name.localeCompare(b.name));
    const versions:WorkflowVersion[]=[];
    for(const file of files){
      const version=versionSchema.parse(JSON.parse(await readFile(join(folder,file.name),'utf8')));
      if(version.version!==versions.length+1 || Number(file.name.slice(0,9))!==version.version)throw Error('流程版本记录有缺口，请核对本机存档。');
      versions.push(version);
    }
    return {id,versions};
  }
  async function state():Promise<WorkflowState> {
    const entries=await dirs(libraryRoot);
    const workflows:WorkflowEntry[]=[];
    for(const d of entries)if(d.isDirectory() && z.string().uuid().safeParse(d.name).success){
      const entry=await history(d.name);
      if(entry.versions.length)workflows.push(entry);
    }
    return {workflows:workflows.sort((a,b)=>b.versions[b.versions.length-1].createdAt.localeCompare(a.versions[a.versions.length-1].createdAt))};
  }
  function catalogItem(id:string, {evidence: _evidence, ...version}:WorkflowVersion):CatalogItem {
    return {id,...version};
  }
  async function catalog():Promise<CatalogItem[]> {
    return (await state()).workflows.map(entry=>catalogItem(entry.id,entry.versions[entry.versions.length-1]));
  }
  async function readVersion(id:string,version:number):Promise<WorkflowVersion> {
    z.uuid().parse(id);
    z.number().int().min(1).max(999999999).parse(version);
    const file=join(libraryRoot,id,String(version).padStart(9,'0')+'.json');
    let raw:string;
    try {raw=await readFile(file,'utf8');}
    catch(error) {if(isMissing(error))throw new WorkflowConflictError('本机流程库缺少指定版本。');throw error;}
    const result=versionSchema.parse(JSON.parse(raw));
    if(result.version!==version)throw new WorkflowConflictError('版本记录与文件编号不一致。');
    return result;
  }
  async function getVersion(id:string,version:number) {
    return catalogItem(id,await readVersion(id,version));
  }
  async function validateTools(draft:WorkflowDraft) {
    if (!draft.stepTools) return;
    if (draft.kind!=='workflow' || draft.stepTools.length!==draft.steps.length) throw Error('工具组合必须与工作流步骤逐项对应。');
    const versions=new Map<string,CatalogItem>();
    for(const tools of draft.stepTools) {
      const seen=new Set<string>();
      for(const ref of tools) {
        if(seen.has(ref.entryId))throw Error('同一步骤不能重复添加同一工具。');
        seen.add(ref.entryId);
        const key=ref.entryId+'@'+ref.version;
        const actual=versions.get(key) ?? await getVersion(ref.entryId,ref.version);
        if(actual.kind!=='tool' || actual.title!==ref.title)throw Error('所选工具版本无效，请重新选择。');
        versions.set(key,actual);
      }
    }
  }
  async function save(input:unknown, newId?:string) {
    const data=saveSchema.parse(input);
    await validateTools(data.draft);
    if(data.status==='verified' && !data.draft.steps.length)throw Error('请先填写经过核对的工具用法或流程步骤，再确认为成熟版本。');
    if(!data.id && data.expectedVersion!==0)throw Error('新流程的起始版本应为 0。');
    const id=data.id ?? newId ?? randomUUID();
    const entry=await history(id);
    if(data.id && !entry.versions.length)throw new WorkflowConflictError('原流程记录已不存在，请重新打开流程库。');
    if(entry.versions.length!==data.expectedVersion)throw new WorkflowConflictError('这个流程已有新版本，请重新读取后再保存。');
    const version:WorkflowVersion={...data.draft,status:data.status,note:data.note??'',version:entry.versions.length+1,createdAt:new Date().toISOString()};
    const folder=join(libraryRoot,id);
    await mkdir(folder,{recursive:true,mode:0o700});
    const output=join(folder,String(version.version).padStart(9,'0')+'.json');
    const temp=join(folder,'.'+randomUUID()+'.tmp');
    try {
      await writeFile(temp,JSON.stringify(version),{flag:'wx',mode:0o600});
      // Atomic no-replace publication also protects against simultaneous processes.
      try {await link(temp,output);}
      catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')throw new WorkflowConflictError('此版本已由另一项编辑保存，请重新读取。');throw e;}
    } finally {await unlink(temp).catch(e=>{if(!isMissing(e))throw e;});}
    entry.versions.push(version);
    return entry;
  }
  async function catalogSave(input:unknown) {
    const data=z.object({
      id:z.uuid().optional(),requestId:z.uuid().optional(),expectedVersion:saveSchema.shape.expectedVersion,
      draft:draftSchema.omit({evidence:true}),
    }).strict().parse(input);
    const id=data.id ?? data.requestId ?? randomUUID();
    const versions=(await history(id)).versions;
    const original=versions[data.expectedVersion-1];
    if(data.id && original?.kind!==data.draft.kind)throw new WorkflowConflictError('条目类型或版本已改变，请刷新后重试。');
    const draft={...data.draft,evidence:original?.evidence ?? []};
    const retry=versions[data.expectedVersion];
    if(retry && retry.status==='draft' && JSON.stringify(draftSchema.strip().parse(retry))===JSON.stringify(draftSchema.parse(draft)))
      return catalogItem(id,retry);
    const saved=await save({id:data.id,expectedVersion:data.expectedVersion,draft,status:'draft'},id);
    return catalogItem(saved.id,saved.versions[saved.versions.length-1]);
  }
  async function exportVerified(includeExamples=false):Promise<string> {
    const {workflows}=await state();
    const lines:string[]=[];
    for(const entry of workflows) {
      const v=[...entry.versions].reverse().find(row=>row.status==='verified' && (!includeExamples || row.evidence.length));
      if(!v)continue;
      if(includeExamples) {
        lines.push(JSON.stringify({
          format:'chasey.workflow-pair.v1',id:entry.id,version:v.version,input:{evidence:v.evidence},
          output:{kind:v.kind,title:v.title,purpose:v.purpose,steps:v.steps,checks:v.checks,stepTools:v.stepTools},
        }));
        continue;
      }
      const provenance=v.evidence.map(e=>({
        source:e.source,title:e.title,locator:e.locator,role:e.role,excerptSha256:createHash('sha256').update(e.excerpt).digest('hex'),
      }));
      lines.push(JSON.stringify({format:datasetFormat,id:entry.id,version:v.version,createdAt:v.createdAt,kind:v.kind,title:v.title,purpose:v.purpose,steps:v.steps,checks:v.checks,stepTools:v.stepTools,note:v.note,provenance}));
    }
    return lines.length ? lines.join('\n')+'\n' : '';
  }
  async function handle(action:string,input:unknown) {
    if(action==='import-backup')return backups.importFrom(input);
    if(action==='sessions') {
      const {offset,limit,collection,source}=pageSchema.extend({
        collection:z.enum(['all','local','backups']).default('all'),source:chatSource.optional(),
      }).strict().parse(input);
      const local=collection==='backups' ? [] : await sources();
      const saved=collection==='local' ? [] : await backups.list(source);
      const list=[...local.filter(row=>!source || row.source===source),...saved]
        .sort((a,b)=>b.modifiedAt.localeCompare(a.modifiedAt) || a.id.localeCompare(b.id));
      return {items:list.slice(offset,offset+limit),total:list.length,nextOffset:offset+limit<list.length?offset+limit:null} satisfies WorkflowSessionList;
    }
    if(action==='preview') {
      const schema=z.union([
        pageSchema.extend({sessionId:text(1600)}).strict(),
        pageSchema.extend({source:chatSource,name:text(320),content:z.string().max(maxChatJsonBytes)}).strict(),
      ]);
      const p=schema.parse(input);
      if('sessionId' in p)return previewSession(p.sessionId,p.offset,p.limit);
      const bytes=Buffer.from(p.content,'utf8');
      if(bytes.length>maxChatJsonBytes)throw Error('上传的原始记录超过 10 MiB，请使用本机文件预览。');
      return previewChatBytes({source:p.source,name:basename(p.name),location:basename(p.name),size:bytes.length,
        read:async(a,b)=>bytes.subarray(a,b)},p.offset,p.limit);
    }
    if(action==='extract') {
      const p=z.object({evidence:evidenceList,kind:kindSchema.default('workflow')}).strict().parse(input);
      return extractDraft(p.evidence,p.kind);
    }
    if(action==='save')return save(input);
    if(action==='catalog-save')return catalogSave(input);
    throw Error('未知的流程库操作。');
  }
  const dreaming = createWorkflowDreams(dataDir, {
    list: () => backups.list(),
    preview: async (id,offset,limit) => {
      if (!id.startsWith('backup/')) throw Error('经验回顾只读取已导入的备份。');
      return previewSession(id,offset,limit);
    },
    entries: async () => (await state()).workflows,
    insert: (id,draft) => save({expectedVersion:0,status:'draft',note:'来自经验复盘，请结合原始对话核对适用条件和步骤。',draft},id),
  });
  return {state,catalog,getVersion,readVersion,handle,exportVerified,dreaming};
}
