import { ui } from './interface-language';
import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, FolderOpen, Import, Search } from 'lucide-react';
import { previewWorkflowFile, type BackupImportResult, type ChatSource, type WorkflowEvidence, type WorkflowPreview, type WorkflowSession as SessionFile, type WorkflowSessionList as SessionPage } from './workflow-library';
import type { LiteratureHit, LiteratureSearch } from './literature';

export type WorkflowRequest = <T>(path:string, body?:unknown)=>Promise<T>;
type ChosenFile = {session:SessionFile} | {file:File; source:'codex'|'openclaw'};
export const evidenceKey=(e:WorkflowEvidence)=>JSON.stringify([e.source,e.locator,e.excerpt]);
const api='v1/workflows/';
const sourceNames:Record<ChatSource,string>={codex:'Codex',openclaw:'OpenClaw'};
const sessionsPerPage=20;

function BackupImport({request,onImported}:{request:WorkflowRequest;onImported:(source:ChatSource)=>void}) {
  const [source,setSource]=useState<ChatSource>('codex');
  const [path,setPath]=useState(''),[importing,setImporting]=useState(false),[picking,setPicking]=useState(false);
  const [result,setResult]=useState<BackupImportResult>(),[error,setError]=useState('');
  const picker=(window as Window & {webkit?:{messageHandlers?:{chaseyLocalAssistant?:{
    postMessage:(input:{action:'choose-directory'})=>Promise<string|null>
  }}}}).webkit?.messageHandlers?.chaseyLocalAssistant;

  async function pickDirectory() {
    setPicking(true);setError('');
    try {
      const value=await picker?.postMessage({action:'choose-directory'});
      if(value){setPath(value);setResult(undefined);}
    } catch {setError(ui("无法打开文件夹选择窗口，可将路径粘贴到输入框。"));}
    finally{setPicking(false);}
  }
  async function submit() {
    const location=path.trim();
    if(!location || importing || picking) return;
    setImporting(true);setError('');setResult(undefined);
    try {
      const summary=await request<BackupImportResult>(api+'import-backup',{source,path:location});
      setResult(summary);
      onImported(source);
    } catch(e) {setError((e as Error).message);}
    finally{setImporting(false);}
  }
  return <details className="wf-backup-import">
    <summary><Import size={16}/>{ui("导入聊天备份")}</summary>
    <form onSubmit={e=>{e.preventDefault();void submit();}}>
      <p className="wf-muted">{ui("选择备份所在的文件夹，或粘贴备份路径。导入的聊天会保存在这台 Mac 上。")}</p>
      <fieldset className="wf-fieldset wf-toolbar" disabled={importing || picking}>
        <label>{ui("备份来源")}<select value={source} onChange={e=>{setSource(e.target.value as ChatSource);setResult(undefined);}}>
          <option value="codex">Codex</option><option value="openclaw">OpenClaw</option></select></label>
        <label className="wf-grow">{ui("备份路径")}<input required value={path} placeholder={ui("粘贴 Finder 中复制的完整路径")}
          onChange={e=>{setPath(e.target.value);setResult(undefined);}}/></label>
        {picker && <button className="button secondary" type="button" onClick={()=>void pickDirectory()}><FolderOpen size={15}/>{ui("选择文件夹")}</button>}
        <button className="button primary" disabled={!path.trim()}>{importing?ui("正在导入…"):ui("开始导入")}</button>
      </fieldset>
    </form>
    {importing && <p role="status" className="wf-muted">{ui("正在本机读取备份，大文件可能需要几分钟。")}</p>}
    {result && <p role="status" className="wf-import-result">{ui("已新增")} {result.imported} {ui("个对话，含")} {result.messages} {ui("条消息。已有")} {result.duplicates} {ui("个相同备份，跳过")} {result.skipped} {ui("项。")}</p>}
    {error && <p role="alert" className="notice amber">{error}</p>}
  </details>;
}

function Conversations({request,selected,toggle,backupsOnly=false}:{request:WorkflowRequest;selected:WorkflowEvidence[];toggle:(e:WorkflowEvidence)=>void;backupsOnly?:boolean}) {
  const [collection,setCollection]=useState<'backups'|'local'>('backups');
  const [source,setSource]=useState<ChatSource|''>('');
  const [listing,setListing]=useState<SessionPage>(),[cursor,setCursor]=useState(0),[refresh,setRefresh]=useState(0);
  const [chosen,setChosen]=useState<ChosenFile>(),[preview,setPreview]=useState<WorkflowPreview>();
  const [earlier,setEarlier]=useState<number[]>([]),[offset,setOffset]=useState(0);
  const [format,setFormat]=useState<ChatSource>('codex');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[listError,setListError]=useState('');
  const serial=useRef(0);
  useEffect(()=>{
    let active=true;
    setListing(undefined);setListError('');
    void request<SessionPage>(api+'sessions',{offset:cursor,limit:sessionsPerPage,collection,source:source || undefined})
      .then(data=>{if(active)setListing(data);}).catch(e=>{if(active)setListError((e as Error).message);});
    return ()=>{active=false;};
  },[request,collection,source,cursor,refresh]);
  function imported(provider:ChatSource){
    setCollection('backups');setSource(provider);setCursor(0);setRefresh(n=>n+1);
  }
  async function read(target:ChosenFile,at=0,history:number[]=[]) {
    const seq=++serial.current;setChosen(target);setPreview(undefined);setError('');setBusy(true);
    try {
      const data='session' in target ? await request<WorkflowPreview>(api+'preview',{sessionId:target.session.id,offset:at})
        : await previewWorkflowFile(target.file,target.source,at);
      if(seq===serial.current){setPreview(data);setEarlier(history);setOffset(at);}
    } catch(e){if(seq===serial.current)setError((e as Error).message);} finally {if(seq===serial.current)setBusy(false);}
  }
  function back(){++serial.current;setChosen(undefined);setPreview(undefined);setError('');setBusy(false);}
  return <div className="wf-source-section">
    <div hidden={!!chosen}>
      <BackupImport request={request} onImported={imported}/>
      <div className="wf-toolbar wf-chat-filters">
        {!backupsOnly && <label>{ui("查找范围")}<select value={collection} onChange={e=>{setCollection(e.target.value as typeof collection);setCursor(0);}}>
          <option value="backups">{ui("已导入的备份")}</option><option value="local">{ui("本机对话文件")}</option></select></label>}
        <label>{ui("筛选来源")}<select value={source} onChange={e=>{setSource(e.target.value as typeof source);setCursor(0);}}>
          <option value="">{ui("全部来源")}</option><option value="codex">Codex</option><option value="openclaw">OpenClaw</option></select></label>
      </div>
      {listError && <p className="notice amber" role="alert">{listError} <button className="text-button" onClick={()=>setRefresh(n=>n+1)}>{ui("重试")}</button></p>}
      {!listing && !listError && <p role="status" className="wf-muted">{ui("正在读取对话列表…")}</p>}
      {listing && <>
        <p className="wf-muted">{listing.total ? ui("第 {0}–{1} 个，共 {2} 个对话", [cursor+1, cursor+listing.items.length, listing.total]) :
          collection==='backups' ? (source ? ui("该来源还没有已导入的对话。"):ui("还没有聊天备份。展开「导入聊天备份」选择备份文件夹。")) : ui("未找到匹配的本机对话文件。")}</p>
        <div className="wf-session-list">{listing.items.map(f=><button key={f.id} onClick={()=>void read({session:f})}>
          <b>{f.name}</b><small>{sourceNames[f.source]} · {new Date(f.modifiedAt).toLocaleDateString()} · {f.origin==='backup' && f.messageCount!==undefined ? f.messageCount+ui(" 条消息") : Math.ceil(f.bytes/1024)+' KiB'}</small>
        </button>)}</div>
        <div className="wf-toolbar">{cursor>0 && <button className="text-button" onClick={()=>setCursor(Math.max(0,cursor-sessionsPerPage))}>{ui("上一页对话")}</button>}
          {listing.nextOffset!=null && <button className="text-button" onClick={()=>setCursor(listing.nextOffset!)}>{ui("下一页对话")}</button>}</div>
      </>}
      {!backupsOnly && <details className="wf-single-preview"><summary>{ui("临时预览单个文件")}</summary><div className="wf-toolbar">
        <label>{ui("文件来源")}<select value={format} onChange={e=>setFormat(e.target.value as ChatSource)}><option value="codex">Codex</option><option value="openclaw">OpenClaw</option></select></label>
        <label className="wf-picker">{ui("选择 JSON / JSONL")}<input type="file" accept=".json,.jsonl,.ndjson" aria-label={ui("选择对话文件")}
          onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)void read({file,source:format});}}/></label>
      </div></details>}
    </div>
    {chosen && <><button className="text-button" onClick={back}><ChevronLeft size={14}/>{ui("返回对话列表")}</button>
      <h4>{'session' in chosen?chosen.session.name:chosen.file.name}</h4>
      {preview && <><div className="wf-messages">{preview.items.map((item,i)=><label key={item.locator+'-'+i}>
        <input type="checkbox" checked={selected.some(s=>evidenceKey(s)===evidenceKey(item))} onChange={()=>toggle(item)}/>
        <span><small>{item.role==='assistant'?ui("助手"):ui("用户")} · {item.locator}</small><span>{item.excerpt}</span></span></label>)}</div>
        {!preview.items.length && <p>{ui("这一页没有可选的对话消息。")}</p>}{preview.truncated && <p className="wf-muted">{ui("较长的消息已截取为片段。")}</p>}
        <div className="wf-toolbar">{earlier.length>0 && <button className="text-button" onClick={()=>void read(chosen,earlier[earlier.length-1],earlier.slice(0,-1))}>{ui("上一页消息")}</button>}
        {preview.nextOffset!=null && <button className="text-button" onClick={()=>void read(chosen,preview.nextOffset!,[...earlier,offset])}>{ui("下一页消息")}</button>}</div></>}
    </>}
    {busy && <p role="status">{ui("正在读取…")}</p>}{error && <p role="alert" className="notice amber">{error}</p>}
  </div>;
}
function Literature({request,add}:{request:WorkflowRequest;add:(e:WorkflowEvidence)=>void}) {
  const [query,setQuery]=useState(''),[busy,setBusy]=useState(false),[results,setResults]=useState<LiteratureSearch>();
  const [title,setTitle]=useState(''),[locator,setLocator]=useState(''),[excerpt,setExcerpt]=useState('');
  const [notice,setNotice]=useState(''),[error,setError]=useState('');
  async function search(){
    setBusy(true);setError('');setResults(undefined);
    try{setResults(await request<LiteratureSearch>(api+'literature',{query}));}catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  function choose(p:LiteratureHit){setTitle(p.title.slice(0,320));setLocator('https://doi.org/'+p.doi);setExcerpt(p.abstract);setNotice(p.abstract?ui("已载入摘要，可截取与你的流程有关的句子。"):ui("此条目没有摘要，请从原文摘录相关方法。"));}
  return <div className="wf-source-section"><form className="wf-toolbar" onSubmit={e=>{e.preventDefault();void search();}}>
    <label className="wf-grow">{ui("检索关键词")}<input value={query} placeholder={ui("例如 VASP surface vibrational modes")} onChange={e=>setQuery(e.target.value)} minLength={2} required maxLength={280}/></label>
    <button className="button secondary" disabled={busy || query.trim().length<2}><Search size={15}/>{busy?ui("检索中…"):ui("联网检索")}</button></form>
    <p className="wf-muted">{ui("仅将输入的关键词发送给 Crossref 和 DataCite。也可以直接录入文献摘录。")}</p>
    {error && <p className="notice amber" role="alert">{error}</p>}
    {results && <><p className="wf-muted">{results.hits.length} {ui("条结果")} {results.issues.join(' ')}</p><div className="wf-papers">{results.hits.map(p=><article key={p.doi}>
      <div><a href={'https://doi.org/'+p.doi} target="_blank" rel="noreferrer">{p.title}</a><small>{[p.year,p.venue,p.provider].filter(Boolean).join(' · ')}</small></div>
      <button className="text-button" onClick={()=>choose(p)}>{ui("选用文献")}</button></article>)}</div></>}
    <form className="wf-form wf-citation" onSubmit={e=>{e.preventDefault();if(!title.trim()||!locator.trim()||!excerpt.trim())return;
      add({source:'literature',title:title.trim(),locator:locator.trim(),excerpt:excerpt.trim()});setNotice(ui("已加入所选资料。"));}}>
      <label>{ui("文献标题")}<input required value={title} maxLength={320} onChange={e=>setTitle(e.target.value)}/></label>
      <label>{ui("出处或 DOI")}<input required value={locator} maxLength={2048} placeholder={ui("DOI、链接或书目与页码")} onChange={e=>setLocator(e.target.value)}/></label>
      <label>{ui("方法或结果摘录")}<textarea required value={excerpt} maxLength={6000} rows={4} onChange={e=>setExcerpt(e.target.value)}/></label>
      <div><button className="button secondary">{ui("加入所选资料")}</button></div>{notice && <small role="status">{notice}</small>}
    </form>
  </div>;
}
export function WorkflowSources({request,selected,setSelected,backupsOnly=false}:{request:WorkflowRequest;selected:WorkflowEvidence[];setSelected:(v:WorkflowEvidence[])=>void;backupsOnly?:boolean}) {
  const [tab,setTab]=useState<'chat'|'papers'>('chat'),[error,setError]=useState('');
  function add(e:WorkflowEvidence){if(selected.some(s=>evidenceKey(s)===evidenceKey(e))) return;
    if(selected.length>=24){setError(ui("一次可选 24 段资料。"));return;}setError('');setSelected([...selected,e]);}
  function toggle(e:WorkflowEvidence){if(selected.some(s=>evidenceKey(s)===evidenceKey(e)))setSelected(selected.filter(s=>evidenceKey(s)!==evidenceKey(e)));else add(e);}
  return <section className="wf-card"><h2>{backupsOnly?ui("已导入的对话"):ui("来源资料")}</h2>{!backupsOnly && <div className="wf-tabs">
    <button aria-pressed={tab==='chat'} onClick={()=>setTab('chat')}>{ui("聊天记录")}</button><button aria-pressed={tab==='papers'} onClick={()=>setTab('papers')}>{ui("文献检索与摘录")}</button></div>}
    <div hidden={tab!=='chat'}><Conversations backupsOnly={backupsOnly} request={request} selected={selected} toggle={toggle}/></div>
    {!backupsOnly && <div hidden={tab!=='papers'}><Literature request={request} add={add}/></div>}
    {error && <p className="notice amber" role="alert">{error}</p>}
    {!!selected.length && <details className="wf-picked"><summary>{ui("已选资料 ·")} {selected.length} {ui("段")}</summary>{selected.map((e,i)=><div key={evidenceKey(e)}><span>{i+1}. {e.title} · {e.excerpt.slice(0,95)}</span><button className="text-button" onClick={()=>toggle(e)}>{ui("移除")}</button></div>)}</details>}
  </section>;
}
