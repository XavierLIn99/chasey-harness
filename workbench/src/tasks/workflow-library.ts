import { z } from 'zod';
export type ChatSource = 'codex' | 'openclaw';
export type WorkflowKind = 'workflow' | 'tool';
export type WorkflowStatus = 'draft' | 'verified';
export const workflowRefSchema = z.object({
  entryId:z.uuid(),version:z.number().int().positive(),title:z.string().trim().min(1).max(160),
}).strict();
export type WorkflowRef = z.infer<typeof workflowRefSchema>;
export interface WorkflowEvidence {
  source: ChatSource | 'literature';
  title: string;
  locator: string;
  excerpt: string;
  role?: 'user' | 'assistant';
}
export interface WorkflowDraft {
  kind: WorkflowKind;
  title: string;
  purpose: string;
  steps: string[];
  /** Each step can use several tools. References are pinned to immutable library versions. */
  stepTools?: WorkflowRef[][];
  checks: string[];
  evidence: WorkflowEvidence[];
}
export interface WorkflowVersion extends WorkflowDraft {
  version: number;
  createdAt: string;
  status: WorkflowStatus;
  note: string;
}
export interface WorkflowEntry { id: string; versions: WorkflowVersion[] }
export interface WorkflowState { workflows: WorkflowEntry[] }
export type CatalogItem = Omit<WorkflowVersion,'evidence'> & { id: string };
export interface WorkflowSession {
  id: string;
  sessionId?: string;
  name: string;
  source: ChatSource;
  bytes: number;
  modifiedAt: string;
  origin?: 'backup' | 'local';
  messageCount?: number;
}
export interface BackupImportResult { imported:number; duplicates:number; skipped:number; messages:number }
export interface WorkflowSessionList { items: WorkflowSession[]; total: number; nextOffset: number | null }
export interface WorkflowPreview { items: WorkflowEvidence[]; nextOffset: number | null; skipped: number; truncated: boolean }

export const maxChatJsonBytes = 10 * 1024 * 1024;
export const maxExcerptLength = 6000;
export const maxEvidenceCount = 24;
const scanBytes = 4 * 1024 * 1024;
const utf8 = new TextDecoder();
type ObjectMap = Record<string,unknown>;
function obj(value:unknown):ObjectMap | undefined {
  return value !== null && typeof value==='object' && !Array.isArray(value) ? value as ObjectMap : undefined;
}
function roleText(value:unknown) {
  if (typeof value==='string') return value.trim();
  if (!Array.isArray(value)) return '';
  return value.filter(x=>typeof x==='string' || ['input_text','output_text','text'].includes(String(obj(x)?.type)))
    .map(x=>typeof x==='string' ? x : typeof x.text === 'string' ? x.text : '').join('\n').trim();
}
function message(record:unknown) {
  const outer=obj(record);
  if (!outer) return;
  if (outer.type==='event_msg') {
    const event=obj(outer.payload);
    const role=event?.type==='user_message' ? 'user' : event?.type==='agent_message' ? 'assistant' : null;
    if (role && typeof event?.message==='string') return {role:role as 'user'|'assistant', text:event.message.trim(), event:true};
    return;
  }
  const inner=outer.type==='response_item' ? obj(outer.payload) : obj(outer.message) ?? outer;
  if (!inner || (inner.type && inner.type!=='message') || (inner.role!=='assistant' && inner.role!=='user')) return;
  const text = roleText(inner.content ?? inner.text);
  // Codex records application context and injected wrappers separately from the conversation.
  if (inner.role==='user' && /^(?:<environment_context\b|<turn_aborted\b|<subagent_notification\b|<user_instructions\b|# AGENTS\.md instructions for\b)/i.test(text)) return;
  return {role:inner.role, text, event:false} as const;
}
function chatContainer(json:unknown):unknown[] {
  if (Array.isArray(json)) return json;
  const doc=obj(json);
  for (const key of ['messages','entries','history','events','records']) {
    const rows=doc?.[key];
    if (Array.isArray(rows)) return rows;
  }
  const conversations=doc?.conversations ?? doc?.sessions;
  if (Array.isArray(conversations)) return conversations.flatMap(c=>Array.isArray(c) ? c : Array.isArray(obj(c)?.messages) ? obj(c)!.messages as unknown[] : [c]);
  return [doc];
}

interface ChatBytes {
  format?: 'jsonl';
  source: ChatSource; name: string; location: string; size:number;
  read:(from:number,to:number)=>Promise<Uint8Array>;
}
export async function previewChatBytes(file:ChatBytes,offset=0,limit=40):Promise<WorkflowPreview> {
  if (!Number.isSafeInteger(offset) || offset<0 || !Number.isInteger(limit) || limit<1 || limit>100) throw Error('无效的记录页码。');
  const page:WorkflowPreview={items:[],nextOffset:null,skipped:0,truncated:false};
  const recent = new Map<string,boolean>();
  function collect(record:unknown,locator:string,rememberOnly=false) {
    const item=message(record);
    if (!item?.text) {if (!rememberOnly) page.skipped++;return;}
    // Codex can write an event mirror and a response item for the same chat turn.
    const key=item.role+'\n'+item.text.slice(0,maxExcerptLength);
    if (recent.has(key) && recent.get(key)!==item.event) {recent.delete(key);if (!rememberOnly) page.skipped++;return;}
    if (recent.size>=8) recent.delete(recent.keys().next().value!);
    recent.set(key,item.event);
    if (rememberOnly) return;
    if (item.text.length>maxExcerptLength) page.truncated=true;
    page.items.push({source:file.source,title:file.name,locator:file.location+locator,role:item.role,excerpt:item.text.slice(0,maxExcerptLength)});
  }
  if (file.format!=='jsonl' && /\.json$/i.test(file.name)) {
    if (file.size>maxChatJsonBytes) throw Error('单个 JSON 文件上限是 10 MiB。较大的会话可以分成 JSONL 后逐页打开。');
    let records:unknown[];
    try { records=chatContainer(JSON.parse(utf8.decode(await file.read(0,file.size)))); }
    catch {throw Error('JSON 格式无法读取，请选择原始对话 JSON 或 JSONL 文件。');}
    for(let prior=Math.max(0,offset-16);prior<Math.min(offset,records.length);prior++) collect(records[prior],'',true);
    let i=offset;
    while (i<records.length && page.items.length<limit) {collect(records[i],'#record='+(i+1)); i++;}
    if (i<records.length) page.nextOffset=i;
    return page;
  }
  if (offset>=file.size) return page;
  if (offset>0 && file.source==='codex') {
    // Seed mirror suppression even when the caller paged just after an event record.
    const from=Math.max(0,offset-128*1024);
    const lookback=utf8.decode(await file.read(from,offset)).split('\n');
    if (from>0) lookback.shift();
    for (const line of lookback.slice(-17)) {
      if (!line.trim()) continue;
      try {collect(JSON.parse(line),'',true);} catch { /* The byte window may cut a record. */ }
    }
  }
  const start=Math.max(0,offset-1);
  const plannedEnd=Math.min(file.size,offset+scanBytes);
  const bytes=await file.read(start,plannedEnd);
  // A running chat may be rotated/truncated after stat. Never return a stuck cursor.
  const size=start+bytes.length<plannedEnd ? start+bytes.length : file.size;
  if (offset>=size) return page;
  const atEnd=start+bytes.length>=size;
  let i=offset-start;
  if (offset && bytes[0]!==10) {
    // An oversized record may span multiple windows. Resume at its next newline.
    const end=bytes.indexOf(10,i);
    if (end<0) {page.truncated=true;page.skipped++;page.nextOffset=atEnd?null:start+bytes.length;return page;}
    i=end+1; page.truncated=true;
  }
  while (i<bytes.length && page.items.length<limit) {
    const end=bytes.indexOf(10,i);
    if (end<0 && !atEnd) {
      if (start+i===offset || i===0) {page.truncated=true;page.skipped++;i=bytes.length;}
      break;
    }
    const pos=i;
    i=end<0 ? bytes.length : end+1;
    const line=utf8.decode(bytes.subarray(pos,end<0?bytes.length:end)).trim();
    if (line) {
      try {collect(JSON.parse(line),'#byte='+(start+pos));}
      catch {page.skipped++;}
    }
  }
  page.nextOffset=start+i<size ? start+i : null;
  return page;
}

/** A file chosen in the browser stays on this device; JSONL preview reads one byte window per page. */
export function previewWorkflowFile(file:File,source:ChatSource,offset=0):Promise<WorkflowPreview> {
  const location=(file.webkitRelativePath || file.name).slice(-1500);
  return previewChatBytes({
    source, name:file.name.slice(0,320), location, size:file.size,
    read:async (from,to)=>new Uint8Array(await file.slice(from,to).arrayBuffer()),
  },offset);
}
