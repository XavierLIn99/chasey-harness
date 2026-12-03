import { ui } from './interface-language';
import { useCallback, useEffect, useState } from 'react';
import { Archive, ArrowLeft, Download, FileCode2, GitBranch, Moon, Package, Plus, RefreshCw } from 'lucide-react';
import type { WorkflowDraft, WorkflowEntry, WorkflowEvidence, WorkflowKind, WorkflowState, WorkflowStatus, WorkflowVersion } from './workflow-library';
import { CanvasCatalog } from './CanvasCatalog';
import { WorkflowSources, type WorkflowRequest } from './WorkflowSources';
import { WorkflowPackage } from './WorkflowPackage';
import { WorkflowReflection } from './WorkflowReflection';
import { WorkflowDreams } from './WorkflowDreams';
import { ExecutionPlans, type PlanSeed } from './ExecutionPlans';
import type { Operation, Task } from './types';
import './workflow-library.css';

const api='v1/workflows/';
const labels={workflow:ui("流程"),tool:ui("工具"),draft:ui("草稿"),verified:ui("已复核"),codex:'Codex',openclaw:'OpenClaw',literature:ui("文献")};
const latest=(entry:WorkflowEntry)=>entry.versions[entry.versions.length-1];
function StepEditor({label,items,onChange,onRemove,check=false}:{label:string;items:string[];onChange:(v:string[])=>void;onRemove?:(index:number)=>void;check?:boolean}) {
  const name=check?'验收项':'步骤';
  return <div className="wf-step-editor"><h3>{label}</h3>{items.map((value,i)=><div key={i}>
    <label>{name} {i+1}<textarea rows={Math.min(8,Math.max(2,value.split('\n').length))}
      maxLength={check?2000:3000} value={value} onChange={e=>onChange(items.map((v,j)=>j===i?e.target.value:v))}/></label>
    <button type="button" className="text-button" aria-label={ui("移除")+name+' '+(i+1)} onClick={()=>{onRemove?.(i);onChange(items.filter((_,j)=>j!==i));}}>{ui("移除")}</button>
  </div>)}<button type="button" className="text-button" disabled={items.length>=80} onClick={()=>onChange([...items,''])}>{ui("＋ 添加")}{check?ui("验收项"):ui("步骤")}</button></div>;
}
function Evidence({items}:{items:WorkflowEvidence[]}) {
  return <details className="wf-picked"><summary>{ui("来源依据 ·")} {items.length} {ui("段")}</summary>
    {items.map((e,i)=><article key={i}><small>〔{i+1}〕{labels[e.source]} · {e.title}</small><p>{e.excerpt}</p><code>{e.locator}</code></article>)}</details>;
}
interface Edit { kind?:WorkflowKind; id?:string; expected:number; from?:WorkflowVersion; evidence?:WorkflowEvidence[] }
function WorkflowEditor({edit,request,onSaved,cancel,canUseCodex}:{canUseCodex:boolean;edit:Edit;request:WorkflowRequest;onSaved:(entry:WorkflowEntry)=>void;cancel:()=>void}) {
  const model=edit.from;
  const [selected,setSelected]=useState<WorkflowEvidence[]>(model?.evidence ?? edit.evidence ?? []);
  const [kind,setKind]=useState<WorkflowKind>(model?.kind ?? edit.kind ?? 'workflow');
  const [title,setTitle]=useState(model?.title ?? ''),[purpose,setPurpose]=useState(model?.purpose ?? '');
  const [steps,setSteps]=useState<string[]>(model?.steps ?? []),[checks,setChecks]=useState<string[]>(model?.checks ?? []);
  const [stepTools,setStepTools]=useState(model?.stepTools ?? []);
  const [note,setNote]=useState(''),[status,setStatus]=useState<WorkflowStatus>('draft');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
  function merge(old:string[],items:string[]){return [...new Set([...old.filter(s=>s.trim()),...items])];}
  function appendSteps(items:string[]) {
    const result=[...steps];
    for (const item of items) if (!result.includes(item)) result.push(item);
    return result;
  }
  async function extract(){
    setBusy(true);setError('');setMessage('');
    try {
      const draft=await request<WorkflowDraft>(api+'extract',{kind,evidence:selected});
      setTitle(v=>v || draft.title);setPurpose(v=>v || draft.purpose);
      setSteps(appendSteps(draft.steps));setChecks(v=>merge(v,draft.checks));
      setMessage(ui("候选内容已加入编辑区，请核对顺序、适用条件和验收方法。"));
    }catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  async function save(){
    setBusy(true);setError('');setMessage('');
    try{
      const bindings=steps.flatMap((s,i)=>s.trim()?[stepTools[i] ?? []]:[]);
      const draft:WorkflowDraft={kind,title:title.trim(),purpose:purpose.trim(),steps:steps.filter(s=>s.trim()),checks:checks.filter(s=>s.trim()),evidence:selected,
        ...(kind==='workflow' && bindings.some(row=>row.length) ? {stepTools:bindings} : {})};
      const entry=await request<WorkflowEntry>(api+'save',{id:edit.id,expectedVersion:edit.expected,status,note:note.trim(),draft});
      onSaved(entry);
    }catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  return <><div className="wf-toolbar"><button className="text-button" disabled={busy} onClick={cancel}><ArrowLeft size={15}/>{ui("返回流程库")}</button></div>
    <h1>{edit.id?ui("编写新版本"):ui("从资料提炼流程或工具")}</h1>
    {!!model && <p className="wf-muted">{ui("基于 v")}{model.version} {ui("编辑，保存后生成 v")}{edit.expected+1}。</p>}
    <fieldset disabled={busy} className="wf-fieldset"><WorkflowSources request={request} selected={selected} setSelected={setSelected}/>
    <section className="wf-card"><div className="wf-heading"><h2>{ui("候选内容")}</h2>
      <button className="button secondary" disabled={!selected.length} onClick={()=>void extract()}>{ui("从所选资料提取")}</button></div>
      <p className="wf-muted">{ui("按所选片段在本机提取步骤和检查项，也可以自行编写。")}</p>
      {selected.length > 0 && !canUseCodex && <p className="wf-muted">{ui("在「本机连接」选用 Codex 时，可用它复核所选资料。")}</p>}
      {selected.length > 0 && canUseCodex && <WorkflowReflection key={JSON.stringify([kind,selected.map(e=>e.locator)])} request={request} kind={kind} evidence={selected} setBusy={setBusy}
        apply={suggestion=>{
          const combinedSteps=appendSteps(suggestion.steps),combinedChecks=merge(checks,suggestion.checks);
          const questions=suggestion.questions.map(q=>'待确认 · '+q);
          const combinedNote=merge(note.split('\n'),questions).join('\n');
          const combinedPurpose=merge([purpose],suggestion.purpose?[suggestion.purpose]:[]).join('\n');
          if(combinedSteps.length>80 || combinedChecks.length>80 || combinedNote.length>2000 || combinedPurpose.length>4000){
            setError(ui("合并后超出条目长度，请缩短编辑区的现有内容后再试。"));return false;
          }
          setSteps(combinedSteps);setChecks(combinedChecks);setPurpose(combinedPurpose);setNote(combinedNote);
          setStatus('draft');setError('');setMessage(ui("建议已加入编辑区，疑问保存在本版说明里。核对后可保存。"));return true;
        }}/>}
      <form className="wf-form" onSubmit={e=>{e.preventDefault();void save();}}>
        <div className="wf-row"><label>{ui("条目类型")}<select value={kind} onChange={e=>setKind(e.target.value as WorkflowKind)}><option value="workflow">{ui("流程")}</option><option value="tool">{ui("工具")}</option></select></label>
          <label className="wf-grow">{ui("名称")}<input value={title} required maxLength={160} onChange={e=>setTitle(e.target.value)} placeholder={ui("例如 表面吸附体系的振动频率检查")}/></label></div>
        <label>{ui("用途与适用条件")}<textarea rows={2} maxLength={4000} value={purpose} onChange={e=>setPurpose(e.target.value)}/></label>
        <StepEditor label={kind==='workflow'?ui("操作步骤"):ui("工具用法")} items={steps} onChange={setSteps}
          onRemove={i=>setStepTools(previous=>previous.filter((_,j)=>j!==i))}/>
        <StepEditor label={ui("验收方法")} items={checks} onChange={setChecks} check/>
        <label>{ui("本版说明")}<input maxLength={2000} value={note} onChange={e=>setNote(e.target.value)} placeholder={ui("例如 核对了单位，补充了虚频判断条件")}/></label>
        <div className="wf-toolbar"><label>{ui("保存为")}<select value={status} onChange={e=>setStatus(e.target.value as WorkflowStatus)}><option value="draft">{ui("待复核草稿")}</option><option value="verified">{ui("我已复核")}</option></select></label>
          <button className="button primary" disabled={!edit.id && !selected.length}>{busy?ui("处理中…"):edit.id?ui("保存新版本"):ui("保存首个版本")}</button></div>
        {!edit.id && !selected.length && <small>{ui("先选取至少一段对话或文献依据。")}</small>}
        {status==='verified' && <small>{ui("已复核的版本可导出为训练样本。请先核实步骤和验收方法。")}</small>}
      </form>
      {message && <p role="status">{message}</p>}{error && <p className="notice amber" role="alert">{error}</p>}
    </section></fieldset></>;
}
export function WorkflowLibraryPage({request,tasks,onCreatePlan,initialTaskId,initialKind = 'workflow',canUseCodex = false}:{
  canUseCodex?:boolean;
  request:WorkflowRequest;
  tasks:Task[];
  initialTaskId?:string;
  initialKind?:WorkflowKind;
  onCreatePlan:(operation:Extract<Operation,{type:'addWorkflowPlan'}>)=>Promise<void>;
}) {
  const [state,setState]=useState<WorkflowState>(),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
  const [edit,setEdit]=useState<Edit>(),[id,setId]=useState(''),[version,setVersion]=useState(0);
  const [view,setView]=useState<'library'|'backups'|'package'|'dreams'|'execution'>(initialTaskId?'execution':'library'),[backupEvidence,setBackupEvidence]=useState<WorkflowEvidence[]>([]);
  const [planSeed,setPlanSeed]=useState<PlanSeed>();
  const [query,setQuery]=useState(''),[kind,setKind]=useState<WorkflowKind>(initialKind);
  const reloadLibrary=useCallback(()=>setRefresh(n=>n+1),[]);
  useEffect(()=>{let active=true;
    void request<WorkflowState>(api+'state').then(data=>{if(active){setState(data);setError('');}}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};},[request,refresh]);
  const entry=state?.workflows.find(w=>w.id===id);
  const current=entry?.versions.find(v=>v.version===version) ?? (entry && latest(entry));
  const verifiedCount=state?.workflows.filter(w=>w.versions.some(v=>v.status==='verified')).length ?? 0;
  function saved(item:WorkflowEntry){
    setState(s=>({workflows:[item,...(s?.workflows ?? []).filter(w=>w.id!==item.id)]}));
    setId(item.id);setVersion(latest(item).version);setKind(latest(item).kind);setEdit(undefined);setView('library');setBackupEvidence([]);setError('');
  }
  const entries = state?.workflows.map(item => ({ ...latest(item), id:item.id }));
  function review(id:string, version:number) {
    setId(id); setVersion(version); setView('library');
    const owner = state?.workflows.find(item => item.id === id);
    if (owner) setKind(latest(owner).kind);
  }
  return <div className="full-page wf-page">{edit?<WorkflowEditor canUseCodex={canUseCodex} edit={edit} request={request} onSaved={saved} cancel={()=>setEdit(undefined)}/>
    :view==='execution'?<ExecutionPlans canUseCodex={canUseCodex} request={request} tasks={tasks} initialTaskId={initialTaskId} source={planSeed} close={()=>setView('library')}/>
    :view==='dreams'?<WorkflowDreams request={request} entries={state?.workflows} libraryError={error} reloadLibrary={reloadLibrary}
      close={()=>setView('library')} openEntry={itemId=>review(itemId,0)}/>
    :view==='package'?<WorkflowPackage request={request} tasks={tasks} onCreatePlan={onCreatePlan} close={()=>setView('library')}/>:view==='backups'?<>
    <button className="text-button" onClick={()=>setView('library')}><ArrowLeft size={15}/>{ui("返回流程库")}</button>
    <header className="wf-heading"><h1>{ui("聊天备份")}</h1>{backupEvidence.length>0 && <button className="button primary"
      onClick={()=>setEdit({expected:0,evidence:backupEvidence})}><Plus size={16}/>{ui("用所选")} {backupEvidence.length} {ui("段消息新建")}</button>}</header>
    <p className="wf-muted">{ui("打开对话查看原文。勾选需要的消息，可以据此编写流程或工具。")}</p>
    <WorkflowSources backupsOnly request={request} selected={backupEvidence} setSelected={setBackupEvidence}/>
  </>:<>
    <header className="wf-heading"><h1>{ui("经验流程库")}</h1><div className="wf-toolbar">
      <button className="button secondary" onClick={()=>setView('package')}><Package size={16}/>{ui("计算工具包")}</button>
      <button className="button secondary" onClick={()=>{setPlanSeed(undefined);setView('execution');}}><FileCode2 size={16}/>{ui("执行方案库")}</button>
      <button className="button secondary" onClick={()=>setView('backups')}><Archive size={16}/>{ui("聊天备份")}</button>
      <button className="button secondary" onClick={()=>setView('dreams')}><Moon size={16}/>{ui("睡眠复盘")}</button>
      <button className="button primary" onClick={()=>setEdit({kind,expected:0})}><Plus size={16}/>{ui("从资料新建")}</button></div></header>
    <p className="wf-muted">{ui("在这里维护可复用的工作流和工具，保留每次修订的版本。在课题中管理实际任务、目录和作业。")}</p>
    {error && <p className="notice amber" role="alert">{error} <button className="text-button" onClick={()=>setRefresh(n=>n+1)}>{ui("重试")}</button></p>}
    {entry && current ? <section className="wf-card"><button className="text-button" onClick={()=>setId('')}><ArrowLeft size={14}/>{ui("全部条目")}</button>
      <div className="wf-heading"><h2>{current.title}</h2><div className="wf-toolbar">
        <button className="button secondary" onClick={()=>{setPlanSeed({id:entry.id,version:current.version,title:current.title,description:current.purpose});setView('execution');}}><FileCode2 size={15}/>{ui("制作执行方案")}</button>
        <button className="button secondary" onClick={()=>setEdit({id:entry.id,expected:latest(entry).version,from:current})}><GitBranch size={15}/>{ui("基于此版修订")}</button></div></div>
      <div className="wf-toolbar"><label>{ui("版本记录")}<select value={current.version} onChange={e=>setVersion(Number(e.target.value))}>{[...entry.versions].reverse().map(v=><option key={v.version} value={v.version}>v{v.version} · {labels[v.status]} · {new Date(v.createdAt).toLocaleDateString()}</option>)}</select></label>
      <a className="button secondary" href={'/api/'+api+'versions/'+encodeURIComponent(entry.id)+'/'+current.version+'/guide.md'} download><Download size={14}/>{ui("下载这一版")}</a></div>
      {current.note && <p className="wf-muted">{ui("本版说明")}　{current.note}</p>}<h3>{ui("用途与适用条件")}</h3><p>{current.purpose}</p>
      <h3>{current.kind==='tool'?ui("工具用法"):ui("操作步骤")}</h3><ol>{current.steps.map((s,i)=><li key={i}>{s}
        {current.stepTools?.[i]?.length ? <small> · {current.stepTools[i].map(ref=>ref.title+' v'+ref.version).join('、')}</small> : null}</li>)}</ol>
      <h3>{ui("验收方法")}</h3>{current.checks.length?<ul>{current.checks.map((s,i)=><li key={i}>{s}</li>)}</ul>:<p>{ui("尚未填写。")}</p>}
      <Evidence items={current.evidence}/>
    </section>:<section className="wf-card">
      <nav className="wf-tabs" aria-label={ui("经验条目类别")}>
        <button type="button" aria-pressed={kind==='workflow'} onClick={()=>setKind('workflow')}>{ui("工作流模板")}</button>
        <button type="button" aria-pressed={kind==='tool'} onClick={()=>setKind('tool')}>{ui("基础工具")}</button>
      </nav>
      <div className="wf-toolbar"><label className="wf-grow">{ui("查找")}{kind==='workflow'?ui("工作流"):ui("基础工具")}<input value={query} onChange={e=>setQuery(e.target.value)} placeholder={ui("搜索名称或用途")}/></label>
        <button className="icon-button" aria-label={ui("刷新经验库")} onClick={reloadLibrary}><RefreshCw size={16}/></button></div>
      {!state && !error && <p role="status">{ui("正在读取本机流程库…")}</p>}
      <CanvasCatalog key={kind} kind={kind} request={request} entries={entries} query={query} onSaved={reloadLibrary} onReview={review}/>
      <div className="wf-export">{verifiedCount>0 && <a className="button secondary" href="/api/v1/workflows/dataset.jsonl" download><Download size={15}/>{ui("导出已复核样本")}</a>}
      {verifiedCount>0 && <a className="button secondary" href="/api/v1/workflows/training-pairs.jsonl" download><Download size={15}/>{ui("导出训练对（含所选原文）")}</a>}
      <small>{verifiedCount?ui("每项取最近一次已复核版本。训练对包含该版勾选的原文和已核实的步骤，共 ")+verifiedCount+ui(" 条。"):ui("条目复核后可导出 JSONL 样本。")}</small></div>
    </section>}</>}</div>;
}
