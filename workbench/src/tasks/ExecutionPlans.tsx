import { ui } from './interface-language';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, FileCode2, Plus, RefreshCw } from 'lucide-react';
import type { PlanAction, PlanCatalog, PlanRef, PlanScope } from './execution-plans';
import type { ExecutionPlanRun } from '../../task-server/execution-plan-runs';
import type { Task } from './types';
import type { WorkflowRequest } from './WorkflowSources';
import { ExecutionPlansEditor, type PlanEdit, type PlanSeed } from './ExecutionPlansEditor';
import { ExecutionPlansDetail, executionUsage } from './ExecutionPlansDetail';
import './ExecutionPlans.css';

export type { PlanSeed } from './ExecutionPlansEditor';
export interface ExecutionCatalog extends PlanCatalog { runs:ExecutionPlanRun[]; directories:string[] }
const endpoint='v1/execution-plans';
interface Props { canUseCodex?:boolean; request: WorkflowRequest; tasks:Task[]; close:()=>void; initialTaskId?:string; source?:PlanSeed }

export function ExecutionPlans({request,tasks,close,initialTaskId,source,canUseCodex = false}:Props) {
  const [state,setState]=useState<ExecutionCatalog>();
  const [scope,setScope]=useState<PlanScope>('general'),[selected,setSelected]=useState<PlanRef>();
  const [edit,setEdit]=useState<PlanEdit|undefined>(source?{mode:'create',scope:'special',source}:undefined);
  const [error,setError]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const fetching=useRef(0),locked=useRef(false),opened=useRef(false);
  const retry=useRef({key:'',id:''});
  const refresh=useCallback(async()=>{
    const token=++fetching.current;
    try {
      const snapshot=await request<ExecutionCatalog>(endpoint);
      if(token!==fetching.current || locked.current) return;
      setState(snapshot);setError('');
      if(!opened.current){
        opened.current=true;
        const matches=snapshot.bindings.filter(b=>b.task.id===initialTaskId);
        if(matches.length===1 && !source) setSelected({planId:matches[0].planId,version:matches[0].version});
      }
    } catch(e){if(token===fetching.current) setError((e as Error).message);}
  },[request,initialTaskId,source]);
  useEffect(()=>{void refresh();return()=>{fetching.current++;};},[refresh]);
  useEffect(()=>{
    if(busy || !state?.runs.some(r=>r.status==='running'))return;
    const timer=window.setInterval(()=>void refresh(),1800);
    return()=>window.clearInterval(timer);
  },[busy,refresh,state]);
  const plan=state?.plans.find(p=>p.id===selected?.planId);
  const version=plan?.versions.find(v=>v.version===selected?.version) ?? plan?.versions.at(-1);
  const initialTask=tasks.find(t=>t.id===initialTaskId);
  const taskBindings=state?.bindings.filter(b=>b.task.id===initialTaskId) ?? [];
  function open(ref:PlanRef) {setSelected(ref);setEdit(undefined);setError('');setMessage('');}
  function begin() {
    if(locked.current)return false;
    locked.current=true;fetching.current++;setBusy(true);setError('');setMessage('');return true;
  }
  function done(){locked.current=false;setBusy(false);}
  async function mutate(action:PlanAction) {
    if(!begin())return;
    try {
      const result=await request<ExecutionCatalog>(endpoint,action);
      setState(result);
      if(action.action==='assign'){setMessage(ui("已将所选任务固定到 v")+action.ref.version+'。');return;}
      const entry=action.action==='revise'?result.plans.find(p=>p.id===action.planId)
        :action.action==='promote'?result.plans.find(p=>p.scope==='general' && p.parent?.planId===action.from.planId && p.parent.version===action.from.version)
        :result.plans.find(p=>p.id===action.requestId);
      if(entry){
        setSelected({planId:entry.id,version:action.action==='promote'?1:entry.versions.at(-1)!.version});setScope(entry.scope);
      }
      setEdit(undefined);
      setMessage(action.action==='promote'?ui("已将选定版本收入通用库。"):ui("已保存固定脚本版本。"));
    } catch(e){setError((e as Error).message);}finally{done();}
  }
  async function run(taskId:string,ref:PlanRef,cwd:string|null) {
    if(!begin())return;
    const key=JSON.stringify([taskId,ref.planId,ref.version,cwd]);
    if(retry.current.key!==key)retry.current={key,id:crypto.randomUUID()};
    try {
      const record=await request<ExecutionPlanRun>(endpoint+'/run',{id:retry.current.id,taskId,ref,cwd});
      setState(s=>s && {...s,runs:[record,...s.runs.filter(r=>r.id!==record.id)]});
      retry.current={key:'',id:''};setMessage(ui("已记录本次执行，可展开下方记录查看结果。"));
    } catch(e){setError((e as Error).message);}finally{done();}
  }
  async function cancelRun(id:string) {
    if(!begin())return;
    try{
      const record=await request<ExecutionPlanRun>(endpoint+'/cancel',{id});
      setState(s=>s && {...s,runs:s.runs.map(r=>r.id===id?record:r)});
      setMessage(ui("停止请求已发送。"));
    }catch(e){setError((e as Error).message);}finally{done();}
  }
  function back() {
    setError('');setMessage('');
    if(edit){setEdit(undefined);if(source && !state?.plans.length)close();}
    else if(selected){if(plan)setScope(plan.scope);setSelected(undefined);}
    else close();
  }
  function startEdit(next:PlanEdit){setError('');setMessage('');setEdit(next);}
  const visible=(state?.plans ?? []).filter(p=>p.scope===scope);
  return <div className="exec-library">
    <button type="button" className="text-button" disabled={busy} onClick={back}><ArrowLeft size={15}/>
      {edit && selected?ui("返回方案"):edit || selected?ui("返回执行方案库"):ui("返回经验流程库")}</button>
    <header className="wf-heading exec-header"><h1>{ui("执行方案库")}</h1>
      {!edit && !selected && <button className="button primary" disabled={!state || busy} onClick={()=>startEdit({mode:'create',scope})}>
        <Plus size={15}/>{ui("新建执行方案")}</button>}
    </header>
    {error && <p role="alert" className="notice amber">{error}{!busy && <button className="text-button" onClick={()=>void refresh()}>{ui("刷新方案库")}</button>}</p>}
    {message && <p role="status" className="exec-message">{message}</p>}
    {!state && !error && <p role="status">{ui("正在读取执行方案…")}</p>}
    {state && (edit?<ExecutionPlansEditor canUseCodex={canUseCodex} edit={edit} tasks={tasks} initialTaskId={initialTaskId} busy={busy} request={request}
      outdated={edit.mode==='revise' && state.plans.find(p=>p.id===edit.plan.id)?.versions.at(-1)?.version!==edit.base.version}
      submit={mutate} cancel={back}/> : plan && version ? <ExecutionPlansDetail key={plan.id+'@'+version.version}
        plan={plan} version={version} state={state} tasks={tasks} initialTaskId={initialTaskId} busy={busy}
        select={open} edit={startEdit} mutate={mutate} run={run} cancel={cancelRun}/> : <>
      {initialTask && <section className="wf-card"><h2>{initialTask.title}</h2>
        {!taskBindings.length && <p className="wf-muted">{ui("这个任务还没有固定脚本。打开一个方案，选择要使用的版本。")}</p>}
        <div className="wf-entry-list">{taskBindings.map(b=>{
          const item=state.plans.find(p=>p.id===b.planId)?.versions.find(v=>v.version===b.version);
          return item && <button key={b.planId} onClick={()=>open({planId:b.planId,version:b.version})}><strong>{item.title}</strong><small>{ui("已固定 v")}{b.version}</small></button>;
        })}</div></section>}
      <div className="wf-tabs" aria-label={ui("执行方案分类")}>{(['general','special'] as const).map(s=>
        <button key={s} aria-pressed={scope===s} onClick={()=>setScope(s)}>{s==='general'?ui("通用执行方案"):ui("特殊执行方案")} · {state.plans.filter(p=>p.scope===s).length}</button>)}</div>
      <section className="wf-card exec-list"><div className="wf-heading"><p className="wf-muted">
        {scope==='general'?ui("跨任务复用的脚本。为每项任务选择并固定所需版本。"):ui("为特定任务调整的脚本。可以根据实际运行记录，将合适的版本收入通用库。")}</p>
        <button aria-label={ui("刷新执行方案列表")} className="icon-button" onClick={()=>void refresh()}><RefreshCw size={15}/></button></div>
        {!visible.length && <p>{ui("还没有")}{scope==='general'?ui("通用"):ui("特殊")}{ui("方案。可从本机导入 Python 或 Bash 脚本，也可以在经验条目里点「制作执行方案」。")}</p>}
        <div className="wf-entry-list">{visible.map(p=>{
          const v=p.versions.at(-1)!;
          const usage=executionUsage(state.runs,p.id);
          return <button key={p.id} onClick={()=>open({planId:p.id,version:v.version})}>
            <div><strong><FileCode2 size={15}/>{v.title}</strong><p>{v.description || v.filename}</p>
              <small>{usage.tasks} {ui("个任务成功使用 · 共成功运行")} {usage.runs} {ui("次")}</small></div><span>v{v.version}<ChevronRight size={15}/></span>
          </button>;
        })}</div>
      </section></>)}
  </div>;
}
