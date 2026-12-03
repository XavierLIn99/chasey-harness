import { ui } from './interface-language';
import { useRef, useState } from 'react';
import type { ExecutionPlan, PlanAction, PlanScope, ScriptDraft, ScriptVersion } from './execution-plans';
import type { Task } from './types';
import { ExecutionPlanAdvice } from './ExecutionPlanAdvice';
import type { WorkflowRequest } from './WorkflowSources';

export interface PlanSeed { id: string; version: number; title: string; description: string }
export type PlanEdit =
  | { mode: 'create'; scope: PlanScope; source?: PlanSeed }
  | { mode: 'revise' | 'fork'; plan: ExecutionPlan; base: ScriptVersion };

export function TaskChoices({ tasks, value, change, label }: {
  tasks: Task[]; value: string[]; change: (ids: string[]) => void; label: string;
}) {
  const [query, setQuery] = useState('');
  const byId = new Map(tasks.map(t => [t.id,t]));
  const rows = tasks.map(t => {
    let parent = t.parentId, title = t.title;
    const parents = new Set([t.id]);
    while (parent && !parents.has(parent)) {
      const item = byId.get(parent);
      if (!item) break;
      title = item.title + ' / ' + title; parents.add(parent); parent = item.parentId;
    }
    return {id:t.id, title};
  }).filter(t => t.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  return <fieldset className="exec-task-field"><legend>{label}{value.length > 0 && ' · '+value.length}</legend>
    {tasks.length > 10 && <input type="search" aria-label={ui("搜索")+label} value={query} onChange={e=>setQuery(e.target.value)} placeholder={ui("搜索任务或项目")}/>}
    <div className="exec-task-options">{rows.map(t=><label key={t.id}>
      <input type="checkbox" checked={value.includes(t.id)} onChange={e=>change(e.target.checked?[...value,t.id]:value.filter(id=>id!==t.id))}/>
      <span>{t.title}</span></label>)}</div>
    {!rows.length && <small>{tasks.length ? ui("没有匹配的任务。") : ui("画布上还没有任务。")}</small>}
  </fieldset>;
}

function initialDraft(edit: PlanEdit, initialTaskId?: string): ScriptDraft {
  if (edit.mode === 'create') return {
    title:edit.source?.title ?? '', description:edit.source?.description ?? '', filename:'analysis.py',
    runner:'python', script:'', note:'', basisTaskIds:initialTaskId?[initialTaskId]:[],
  };
  const v = edit.base;
  return {title:v.title, description:v.description, filename:v.filename, runner:v.runner,
    script:v.script, note:'', basisTaskIds:initialTaskId ? [initialTaskId] : v.basisTasks.map(t=>t.id)};
}

export function ExecutionPlansEditor({edit,tasks,initialTaskId,busy,outdated,submit,cancel,request,canUseCodex}:{
  canUseCodex:boolean;
  edit:PlanEdit; tasks:Task[]; initialTaskId?:string; busy:boolean;
  submit:(action:PlanAction)=>Promise<void>; cancel:()=>void; request:WorkflowRequest; outdated:boolean;
}) {
  const [draft,setDraft]=useState<ScriptDraft>(()=>{
    const initial=initialDraft(edit,initialTaskId);
    return {...initial,basisTaskIds:initial.basisTaskIds.filter(id=>tasks.some(t=>t.id===id))};
  });
  const [scope,setScope]=useState<PlanScope>(edit.mode==='create'?edit.scope:edit.mode==='fork'?'special':edit.plan.scope);
  const [fileError,setFileError]=useState(''),[loadingFile,setLoadingFile]=useState(false);
  const retryRef=useRef({fingerprint:'',id:''});
  function field<K extends keyof ScriptDraft>(key:K,value:ScriptDraft[K]) {
    setDraft(s=>({...s,[key]:value}));
  }
  async function importFile(file?: File) {
    if (!file) return;
    setLoadingFile(true);setFileError('');
    try {
      const runner=/\.py$/i.test(file.name)?'python':/\.(sh|bash)$/i.test(file.name)?'bash':null;
      if(!runner) throw Error(ui("请选择 .py 或 .sh 脚本。"));
      if(file.size>256*1024) throw Error(ui("脚本超过 256 KiB。"));
      const script=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await file.arrayBuffer());
      if(!script.trim() || script.includes('\0')) throw Error(ui("文件中没有可保存的文本脚本。"));
      setDraft(s=>({...s,filename:file.name,runner,script}));
    } catch(e) {setFileError(e instanceof TypeError?ui("请使用 UTF-8 编码的文本脚本。"):(e as Error).message);}
    finally{setLoadingFile(false);}
  }
  async function save() {
    setFileError('');
    if(new TextEncoder().encode(draft.script).length>256*1024){setFileError(ui("脚本超过 256 KiB。"));return;}
    const fingerprint=JSON.stringify([edit.mode,scope,draft]);
    if(retryRef.current.fingerprint!==fingerprint) retryRef.current={fingerprint,id:crypto.randomUUID()};
    const requestId=retryRef.current.id;
    if(edit.mode==='create') await submit({action:'create',scope,draft,requestId,
      ...(edit.source?{source:{entryId:edit.source.id,version:edit.source.version}}:{})});
    else if(edit.mode==='fork' || outdated) await submit({action:'fork',from:{planId:edit.plan.id,version:edit.base.version},draft,requestId});
    else await submit({action:'revise',planId:edit.plan.id,expectedVersion:edit.base.version,draft});
  }
  return <section className="wf-card exec-editor">
    <div className="wf-heading"><h2>{edit.mode==='create'?ui("新建执行方案"):edit.mode==='fork'?ui("派生特殊方案"):ui("改进脚本版本")}</h2>
      {edit.mode!=='create' && <small>{ui("来源")}　{edit.base.title} · v{edit.base.version}</small>}
      {edit.mode==='create' && edit.source && <small>{ui("经验来源")}　{edit.source.title} · v{edit.source.version}</small>}
    </div>
    <form className="wf-form" onSubmit={e=>{e.preventDefault();void save();}}>
      <fieldset disabled={busy || loadingFile} className="wf-fieldset exec-fields">
        <div className="wf-row"><label className="wf-grow">{ui("方案名称")}<input required maxLength={160} value={draft.title} onChange={e=>field('title',e.target.value)}/></label>
          {edit.mode==='create' && <label>{ui("存入")}<select value={scope} onChange={e=>setScope(e.target.value as PlanScope)}>
            <option value="special">{ui("特殊执行方案")}</option><option value="general">{ui("通用执行方案")}</option></select></label>}</div>
        <label>{ui("适用情况")}<textarea rows={2} maxLength={8000} value={draft.description} onChange={e=>field('description',e.target.value)}/></label>
        <div className="wf-row"><label>{ui("导入脚本文件")}<input type="file" accept=".py,.sh,.bash" onChange={e=>{
          const file=e.currentTarget.files?.[0];e.currentTarget.value='';void importFile(file);
        }}/></label><label>{ui("解释器")}<select value={draft.runner} onChange={e=>{
          const runner=e.target.value as ScriptDraft['runner'];
          setDraft(s=>({...s,runner,filename:['analysis.py','analysis.sh'].includes(s.filename)?(runner==='python'?'analysis.py':'analysis.sh'):s.filename}));
        }}><option value="python">Python</option><option value="bash">Bash</option></select></label></div>
        <label>{ui("脚本文件名")}<input required maxLength={120} value={draft.filename} onChange={e=>field('filename',e.target.value)}/></label>
        <label>{ui("脚本内容")}<textarea className="exec-code" spellCheck={false} required rows={10} placeholder={ui("粘贴脚本，或从上方导入文件")} value={draft.script} onChange={e=>field('script',e.target.value)}/></label>
        <details open={edit.mode!=='create' || !!initialTaskId}><summary>{ui("本版依据的任务")}{draft.basisTaskIds.length>0 && ' · '+draft.basisTaskIds.length}</summary>
          <TaskChoices label={ui("改进依据")} tasks={tasks} value={draft.basisTaskIds} change={ids=>field('basisTaskIds',ids)}/></details>
        {edit.mode!=='create' && !canUseCodex && <p className="wf-muted">{ui("可直接编辑脚本。在「本机连接」选用 Codex 时，也可以请它查看任务反馈并建议改进。")}</p>}
        {edit.mode!=='create' && canUseCodex && <ExecutionPlanAdvice request={request} from={{planId:edit.plan.id,version:edit.base.version}}
          basisTaskIds={draft.basisTaskIds} onApply={(script,note)=>{
            const combined=[draft.note,note].filter(Boolean).join('\n');
            setDraft(s=>({...s,script,note:combined.length<=4000?combined:s.note}));
            setFileError(combined.length>4000?ui("脚本建议已加入。合并后的改动说明超过 4000 字，已保留你原先的说明。"):'');
          }}/>}
        <label>{ui("改动说明")}<textarea rows={2} maxLength={4000} value={draft.note} onChange={e=>field('note',e.target.value)} placeholder={ui("例如，为两项频率计算增加了固定原子的处理")}/></label>
        {outdated && <p role="status">{ui("原方案已有新版本。可以将当前编辑的内容另存为特殊方案。")}</p>}
        <div className="wf-toolbar"><button className="button primary" disabled={!draft.title.trim() || !draft.script.trim() || !draft.filename.trim()}>
          {busy?ui("正在保存…"):outdated?ui("另存为特殊方案"):edit.mode==='revise'?ui("保存新版本"):ui("保存方案")}</button>
          <button type="button" className="button secondary" onClick={cancel}>{ui("取消")}</button></div>
      </fieldset>
      {fileError && <p role="alert" className="notice amber">{fileError}</p>}
    </form>
  </section>;
}
