import { ui } from './interface-language';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ChevronDown, ChevronRight, GitBranch, ListPlus, MoreHorizontal, Pencil, Plus, X } from 'lucide-react';
import { blockingTasks, taskStatuses } from './model';
import type { Operation, ProjectTaskType, Task, Workspace } from './types';
import type { CatalogItem, WorkflowRef } from './workflow-library';
import type { WorkflowRequest } from './WorkflowSources';
import './research-project.css';

type Commit = (operation: Operation) => Promise<void>;
const statusNames = {todo:ui("待开始"),running:ui("进行中"),done:ui("已完成"),failed:ui("待处理")};
const workflowLabel = (ref: WorkflowRef) => ref.title + ' · v' + ref.version;
const workflowKey = (ref: WorkflowRef) => ref.entryId + '/' + ref.version;

function TypeForm({project, current, request, commit, onClose, onLibrary}: {
  project: Task; current?: ProjectTaskType; request: WorkflowRequest; commit: Commit; onClose: () => void; onLibrary: () => void;
}) {
  const [original] = useState(current);
  const [id] = useState(() => current?.id ?? crypto.randomUUID());
  const [name,setName] = useState(current?.name ?? '');
  const [workflow,setWorkflow] = useState(current?.workflow ? workflowKey(current.workflow) : '');
  const [workflows,setWorkflows] = useState<CatalogItem[]>();
  const [readError,setReadError] = useState(''), [error,setError] = useState('');
  const [attempt,setAttempt] = useState(0), [saving,setSaving] = useState(false), [confirmDelete,setConfirmDelete] = useState(false);
  useEffect(() => {
    let live=true;
    setReadError('');
    request<CatalogItem[]>('v1/workflows/catalog').then(items => {
      if(live) setWorkflows(items.filter(item => item.kind==='workflow' && item.steps.length));
    }).catch(reason=>{if(live) setReadError(reason.message);});
    return () => {live=false;};
  },[request,attempt]);
  const refs = (workflows ?? []).map(w => ({entryId:w.id,version:w.version,title:w.title}));
  if (current?.workflow && !refs.some(ref=>workflowKey(ref)===workflowKey(current.workflow!))) refs.unshift(current.workflow);
  async function save(e: FormEvent) {
    e.preventDefault(); if (!name.trim() || saving) return;
    setSaving(true); setError('');
    try {
      const ref=refs.find(item=>workflowKey(item) === workflow);
      if (workflow && !ref) throw Error(ui("请选择可用的工作流版本。"));
      await commit({type:'saveProjectTaskType',expected:original ?? null,definition:{id,projectId:project.id,name:name.trim(),...(ref && {workflow:ref})}});
      onClose();
    } catch(reason) {setError((reason as Error).message);} finally {setSaving(false);}
  }
  async function remove() {
    setSaving(true); setError('');
    try { await commit({type:'deleteProjectTaskType',projectId:project.id,id}); onClose(); }
    catch(reason) {setError((reason as Error).message);} finally {setSaving(false);}
  }
  return <form className="topic-form" onSubmit={save} aria-label={ui("课题任务类型设置")}>
    <fieldset disabled={saving}><div className="topic-form-head"><h3>{current ? ui("编辑任务类型") : ui("新建任务类型")}</h3><button type="button" className="icon-button" title={ui("关闭类型设置")} onClick={onClose}><X size={15}/></button></div>
      <label>{ui("类型名称")}<input value={name} required autoFocus maxLength={80} onChange={e=>setName(e.target.value)} placeholder={ui("例如：结构优化（GO）")}/></label>
      <label>{ui("默认工作流")}<select value={workflow} onChange={e=>setWorkflow(e.target.value)}><option value="">{ui("手动安排步骤")}</option>{refs.map(ref=><option key={workflowKey(ref)} value={workflowKey(ref)}>{workflowLabel(ref)}{workflows?.some(w => w.id===ref.entryId && w.version===ref.version && w.status==='draft')?ui(" · 草稿"):''}</option>)}</select></label>
      {readError ? <p role="alert">{ui("工作流读取失败。")}<button type="button" className="text-button" onClick={()=>setAttempt(n=>n+1)}>{ui("重新读取")}</button></p> : !workflows ? <small>{ui("正在读取经验流程库…")}</small> : !workflows.length ? <button type="button" className="text-button" onClick={onLibrary}>{ui("打开经验流程库创建工作流")}</button> : null}
      {current && <small>{ui("默认工作流用于今后新建的任务。已有任务保留各自的步骤和版本。")}</small>}
      {error && <p role="alert" className="notice amber">{error}</p>}
      <div className="topic-form-actions"><button className="button primary" disabled={!name.trim()}>{ui("保存类型")}</button>
      {current && !confirmDelete && <button type="button" className="text-button" onClick={()=>setConfirmDelete(true)}>{ui("删除类型…")}</button>}</div>
      {confirmDelete && <div className="notice amber">{ui("删除后，该类型的任务会归入「未分类」。")}
        <button type="button" className="text-button" onClick={()=>void remove()}>{ui("确认删除类型")}</button><button type="button" className="text-button" onClick={()=>setConfirmDelete(false)}>{ui("取消")}</button></div>}
    </fieldset>
  </form>;
}

function AddTasks({project,types,initialType,commit,onClose}:{
  project:Task; types:ProjectTaskType[]; initialType:string; commit:Commit; onClose:()=>void;
}) {
  const [typeId,setTypeId]=useState(initialType), [names,setNames]=useState('');
  const [busy,setBusy]=useState(false), [error,setError]=useState('');
  const pending=useRef<{id:string;title:string}[]>([]);
  const running=useRef(false);
  const chosen=types.find(t=>t.id===typeId);
  const titles=names.split('\n').map(s=>s.trim()).filter(Boolean);
  function reset() {pending.current=[];setError('');}
  async function submit(e:FormEvent) {
    e.preventDefault(); if(running.current || !titles.length) return;
    if(titles.some(title=>title.length>200)){setError(ui("每个任务名称最多 200 个字符。"));return;}
    if(typeId && !chosen) {setError(ui("这个任务类型已被删除，请重新选择。"));return;}
    running.current=true;setBusy(true);setError('');
    if(!pending.current.length) pending.current=titles.map(title=>({id:crypto.randomUUID(),title}));
    try {
      while(pending.current.length) {
        const item=pending.current[0];
        await commit({type:'createProjectTask',projectId:project.id,typeId:typeId || null,expectedWorkflow:chosen?.workflow ?? null,...item});
        pending.current.shift();
        setNames(pending.current.map(row=>row.title).join('\n'));
      }
      onClose();
    } catch(reason) {setError(ui("以下任务尚待确认。") + (reason as Error).message);}
    finally {running.current=false;setBusy(false);}
  }
  return <form className="topic-form" onSubmit={submit} aria-label={ui("添加课题任务")}><fieldset disabled={busy}>
    <div className="topic-form-head"><h3>{ui("添加具体任务")}</h3><button type="button" className="icon-button" title={ui("关闭添加任务")} onClick={onClose}><X size={15}/></button></div>
    <label>{ui("任务类型")}<select value={typeId} onChange={e=>{reset();setTypeId(e.target.value);}}><option value="">{ui("未分类")}</option>{types.map(type=><option key={type.id} value={type.id}>{type.name}</option>)}</select></label>
    <label>{ui("任务名称（每行一个）")}<textarea autoFocus rows={3} value={names} onChange={e=>{reset();setNames(e.target.value);}} placeholder={ui("初态结构优化\n终态结构优化")}/></label>
    {chosen?.workflow && <small>{ui("每个任务将套用「")}{workflowLabel(chosen.workflow)}{ui("」，生成独立步骤。")}</small>}
    {error && <p role="alert" className="notice amber">{error}</p>}
    <button className="button primary" disabled={!titles.length}>{busy?ui("正在添加…"):titles.length>1?ui("添加 ")+titles.length+ui(" 个任务"):ui("添加任务")}</button>
  </fieldset></form>;
}

export function ProjectTaskClassification({workspace,task,commit}:{
  workspace:Workspace; task:Task; commit:Commit;
}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const project=workspace.tasks.find(t=>t.id===task.parentId);
  if (!project || project.parentId !== null) return null;
  const types=(workspace.projectTaskTypes ?? []).filter(t=>t.projectId===project.id);
  if(!types.length) return null;
  async function change(value:string) {
    setBusy(true);setError('');
    try {await commit({type:'classifyProjectTask',taskId:task.id,typeId:value || null});}
    catch(reason){setError((reason as Error).message);}finally{setBusy(false);}
  }
  return <div className="topic-classification"><label>{ui("课题任务类型")}<select disabled={busy} value={task.projectTypeId ?? ''} onChange={e=>void change(e.target.value)}>
    <option value="">{ui("未分类")}</option>{types.map(type=><option key={type.id} value={type.id}>{type.name}</option>)}</select></label>
    {error && <small role="alert">{error}</small>}</div>;
}

interface Props {
  project:Task; workspace:Workspace; request:WorkflowRequest; commit:Commit;
  onSelect:(id:string)=>void; onManage:(id:string)=>void; selectedId:string|null; onLibrary:()=>void; onResources:()=>void; projectIds:ReadonlySet<string>; filter:string;
}

export function ResearchProject({project,workspace,request,commit,onSelect,onManage,selectedId,onLibrary,onResources,projectIds,filter}:Props) {
  const [editor,setEditor]=useState<{kind:'type'|'task';id:string}>();
  const [collapsed,setCollapsed]=useState<Set<string>>(new Set());
  const types=(workspace.projectTaskTypes ?? []).filter(t=>t.projectId===project.id);
  const tasks=workspace.tasks.filter(t=>t.parentId===project.id);
  const statuses=useMemo(()=>taskStatuses(workspace),[workspace]);
  const groups=[...types.map(type=>({id:type.id,name:type.name,type})),{id:'',name:'未分类',type:undefined}];
  function toggle(id:string) {setCollapsed(prev=>{const next=new Set(prev);if(next.has(id)) next.delete(id);else next.add(id);return next;});}
  function add(typeId:string) {setEditor({kind:'task',id:typeId});setCollapsed(prev=>{const next=new Set(prev);next.delete(typeId);return next;});}
  const completed=tasks.filter(t=>statuses.get(t.id)==='done').length;
  const projectJobCount=workspace.jobLinks?.filter(link=>projectIds.has(link.taskId)).length ?? 0;
  return <section className="topic-overview" aria-label={ui("课题任务总览")}><div className="topic-board">
    <header className="topic-heading"><div><h2>{ui("具体任务")}</h2><p>{tasks.length} {ui("个任务 ·")} {types.length} {ui("种类型 · 已完成")} {completed} {ui("个")}</p></div>
      <div className="topic-tools"><button className="button secondary" onClick={()=>setEditor({kind:'type',id:''})}><ListPlus size={15}/>{ui("新建类型")}</button><button className="button primary" onClick={()=>add('')}><Plus size={15}/>{ui("添加任务")}</button></div>
    </header>
    <button type="button" className="topic-resource-summary" onClick={onResources} aria-label={ui("打开本课题的资源与监测")}>
      <strong>{ui("课题资源")}</strong><span>{ui("已绑目录")} {project.projectResources?.directories.length ?? 0}</span>
      <span>{ui("已选超算")} {project.projectResources?.hosts.length ?? 0}</span><span>{ui("关联作业")} {projectJobCount}</span><ChevronRight size={14}/>
    </button>
    {editor?.kind==='type' && <TypeForm key={'type-'+editor.id} project={project} current={types.find(t=>t.id===editor.id)} request={request} commit={commit} onClose={()=>setEditor(undefined)} onLibrary={onLibrary}/>}
    {editor?.kind==='task' && <AddTasks key={'task-'+editor.id} project={project} types={types} initialType={editor.id} commit={commit} onClose={()=>setEditor(undefined)}/>}
    {groups.map(({id,name,type})=>{
      const all=tasks.filter(t=>(t.projectTypeId ?? '')===id);
      if(!type && !all.length) return null;
      const rows=all.filter(t=>filter==='all' || (filter==='blocked' ? blockingTasks(workspace,t.id).length>0 : statuses.get(t.id)===filter));
      if(filter!=='all' && !rows.length) return null;
      return <section className="topic-group" key={id} aria-label={name}><header>
        <button className="topic-disclose" aria-expanded={!collapsed.has(id)} onClick={()=>toggle(id)}>{collapsed.has(id)?<ChevronRight size={15}/>:<ChevronDown size={15}/>}<strong>{name}</strong><small>{rows.length}</small></button>
        {type?.workflow && <span className="topic-group-workflow" title={ui("新建任务的默认工作流")}><GitBranch size={13}/>{workflowLabel(type.workflow)}</span>}
        <button className="icon-button" aria-label={ui("添加任务到")+name} title={ui("添加任务")} onClick={()=>add(id)}><Plus size={15}/></button>
        {type && <button className="icon-button" aria-label={ui("编辑类型：")+name} title={ui("编辑类型")} onClick={()=>setEditor({kind:'type',id})}><Pencil size={14}/></button>}
      </header>
      {!collapsed.has(id) && (rows.length ? rows.map(task=>{
        const status=statuses.get(task.id)!;
        const waiting=blockingTasks(workspace,task.id).length>0;
        return <div className="topic-task-row" key={task.id}><button className="topic-task" aria-label={ui("查看任务：")+task.title} aria-pressed={selectedId===task.id} onClick={()=>onSelect(task.id)}>
          <span>{task.title}</span>{task.librarySource && <small>{ui("已套用")} {workflowLabel(task.librarySource)}</small>}
          <span className={'status-tag '+(waiting?'blocked':status)}>{waiting?ui("等待依赖"):statusNames[status]}</span><ChevronRight size={14}/>
        </button><button className="icon-button" title={ui("整理任务")} aria-label={ui("整理任务：")+task.title} onClick={()=>onManage(task.id)}><MoreHorizontal size={15}/></button></div>;
      }) : <p className="topic-empty">{ui("这个类型还没有具体任务。")}</p>)}
      </section>;
    })}
    {!tasks.length && !types.length && <p className="topic-empty">{ui("先建一个任务类型并选好工作流，就可以一次添加多个同类任务。")}</p>}
    {filter!=='all' && tasks.length>0 && !tasks.some(t=>filter==='blocked'?blockingTasks(workspace,t.id).length>0:statuses.get(t.id)===filter) && <p className="topic-empty">{ui("本课题没有符合此状态的具体任务。")}</p>}
  </div></section>;
}
