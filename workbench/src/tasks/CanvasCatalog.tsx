import { useEffect, useRef, useState } from 'react';
import { ChevronDown, GitBranch, Plus, Wrench } from 'lucide-react';
import type { Task } from './types';
import type { CatalogItem, WorkflowKind, WorkflowRef } from './workflow-library';
import type { WorkflowRequest } from './WorkflowSources';
import './canvas-catalog.css';

const api = 'v1/workflows/';
const names = { tool: '基础工具', workflow: '工作流' };
interface Target {
  task?: Task;
  onApplied?: (rootId: string) => void | Promise<void>;
}

function useCatalog(request: WorkflowRequest) {
  const [items, setItems] = useState<CatalogItem[]>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    request<CatalogItem[]>(api + 'catalog').then(list => { if (active) setItems(list); })
      .catch((reason: Error) => { if (active) setError(reason.message); });
    return () => { active = false; };
  }, [request, attempt]);
  return { items, error, retry: () => setAttempt(n => n + 1) };
}
function ReadState({ catalog }: { catalog: ReturnType<typeof useCatalog> }) {
  if (catalog.error) return <p role="alert" className="notice amber">{catalog.error} <button type="button" className="text-button" onClick={catalog.retry}>重新读取</button></p>;
  return catalog.items ? null : <p role="status" className="muted">正在读取本机条目…</p>;
}
function SourceRef({ source, request }: { source: WorkflowRef; request: WorkflowRequest }) {
  const [opened,setOpened]=useState(false);
  const [item,setItem]=useState<CatalogItem>();
  const [attempt,setAttempt]=useState(0), [error,setError]=useState('');
  const path=api+'versions/'+encodeURIComponent(source.entryId)+'/'+source.version;
  useEffect(()=>{
    if(!opened) return;
    let active=true;
    setItem(undefined); setError('');
    request<CatalogItem>(path).then(result=>{if(active) setItem(result);})
      .catch((reason:Error)=>{if(active) setError(reason.message);});
    return ()=>{active=false;};
  },[opened,path,attempt,request]);
  return <details className="canvas-source-ref" onToggle={e=>{
    if(e.currentTarget===e.target && e.currentTarget.open) setOpened(true);
  }}>
    <summary>{source.title} · v{source.version}</summary>
    <div>{error ? <p className="notice amber" role="alert">{error} <button type="button" className="text-button" onClick={()=>setAttempt(n=>n+1)}>重试</button></p>
      : !item ? <p role="status">正在读取这个版本…</p> : <>
        {item.purpose && <p>{item.purpose}</p>}
        <strong>{item.kind==='workflow'?'工作流步骤':'工具用法'}</strong><Steps item={item} request={request}/>
        {!!item.checks.length && <><strong>验收方法</strong><ul>{item.checks.map((s,i)=><li key={i}>{s}</li>)}</ul></>}
        <a href={'/api/'+path+'/guide.md'} download>下载这一版说明</a></>}
    </div></details>;
}
function Steps({ item, request }: { item: CatalogItem; request: WorkflowRequest }) {
  return <ol className="catalog-steps">{item.steps.map((step, i) => <li key={i}>{step}
    {item.stepTools?.[i]?.map(ref => <SourceRef key={ref.entryId} source={ref} request={request}/>)}</li>)}</ol>;
}
function ApplyButton({ item, task, onApplied, request }: Required<Target> & { item: CatalogItem; request: WorkflowRequest }) {
  const [rootId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const sending = useRef(false);
  async function apply() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true); setError('');
    try {
      await request(api + 'apply', { id:item.id, version:item.version, parentId:task.id, rootId });
      await onApplied(rootId);
    } catch (reason) { setError((reason as Error).message); }
    finally { sending.current = false; setBusy(false); }
  }
  return <div className="catalog-apply">
    <p>{item.steps.length} 个步骤将按顺序创建在「{task.title}」下，可在项目内单独修改。</p>
    <button type="button" className="button primary" disabled={busy || !item.steps.length} onClick={() => void apply()}>
      <GitBranch size={14}/>{busy ? '正在添加…' : '添加到当前任务'}</button>
    {error && <p className="notice amber" role="alert">{error}</p>}
  </div>;
}

interface StepDraft { text: string; tools: WorkflowRef[] }
function CatalogEditor({ request, kind, item, tools, done, cancel }: {
  request: WorkflowRequest; kind: WorkflowKind; item?: CatalogItem; tools: CatalogItem[];
  done: (result: CatalogItem) => void; cancel: () => void;
}) {
  const [title,setTitle] = useState(item?.title ?? '');
  const [purpose,setPurpose] = useState(item?.purpose ?? '');
  const [steps,setSteps] = useState<StepDraft[]>(() => item?.steps.map((text, i) =>
    ({ text, tools: item.stepTools?.[i] ?? [] })) ?? [{text:'', tools:[]}]);
  const [busy,setBusy] = useState(false), [error,setError] = useState('');
  const [requestId]=useState(() => crypto.randomUUID());
  const submitting=useRef(false);
  function update(index: number, patch: Partial<StepDraft>) {
    setSteps(previous => previous.map((step, i) => i === index ? {...step, ...patch} : step));
  }
  function move(index: number, by: number) {
    setSteps(previous => {
      const next = [...previous];
      [next[index], next[index + by]] = [next[index + by], next[index]];
      return next;
    });
  }
  async function save() {
    if(submitting.current) return;
    submitting.current=true;
    setBusy(true); setError('');
    try {
      const result = await request<CatalogItem>(api + 'catalog-save', {id:item?.id, requestId, expectedVersion:item?.version ?? 0,
        draft:{kind,title, purpose, steps:steps.map(row => row.text.trim()), checks:item?.checks ?? [],
          ...(kind === 'workflow' && steps.some(row => row.tools.length) ? {stepTools:steps.map(row => row.tools)} : {})},
      });
      done(result);
    } catch (reason) { setError((reason as Error).message); } finally { setBusy(false); submitting.current=false; }
  }
  return <form className="catalog-editor" onSubmit={e => { e.preventDefault(); void save(); }}>
    <fieldset className="wf-fieldset" disabled={busy}><h3>{item ? '修订' : '新建'}{names[kind]}</h3>
      <label>名称<input required maxLength={160} value={title} onChange={e => setTitle(e.target.value)}/></label>
      <label>用途<textarea rows={2} maxLength={4000} value={purpose} onChange={e => setPurpose(e.target.value)}/></label>
      {steps.map((row,i) => <div className="catalog-edit-step" key={i}>
        <label>{kind === 'tool' ? '用法' : '步骤'} {i + 1}
          <textarea rows={2} required maxLength={3000} value={row.text} onChange={e => update(i,{text:e.target.value})}/></label>
        {kind === 'workflow' && <div className="catalog-tool-bindings">
          {row.tools.map(ref => <span key={ref.entryId}>{ref.title} · v{ref.version}
            <button type="button" aria-label={'从步骤 ' + (i+1) + ' 移除工具 ' + ref.title}
              onClick={() => update(i,{tools:row.tools.filter(t => t.entryId !== ref.entryId)})}>×</button></span>)}
          {tools.length > 0 && <select value="" aria-label={'为步骤 ' + (i+1) + ' 添加基础工具'} disabled={row.tools.length >= 32}
            onChange={e => {
              const tool=tools.find(t => t.id === e.target.value);
              if (tool) update(i,{tools:[...row.tools,{entryId:tool.id, version:tool.version, title:tool.title}]});
            }}>
            <option value="">选择基础工具（可选）</option>
            {tools.filter(t => !row.tools.some(ref => ref.entryId === t.id)).map(t =>
              <option key={t.id} value={t.id}>{t.title} · v{t.version}</option>)}
          </select>}
        </div>}
        <div className="catalog-step-actions">
          {i > 0 && <button type="button" className="text-button" onClick={() => move(i,-1)}>上移</button>}
          {i + 1 < steps.length && <button type="button" className="text-button" onClick={() => move(i,1)}>下移</button>}
          <button type="button" className="text-button" onClick={() => setSteps(rows => rows.filter((_,n) => n !== i))}>移除这一步</button>
        </div>
      </div>)}
      {kind === 'workflow' && !tools.length && <small>在「基础工具」中建好工具后，可在这里逐步选用。</small>}
      <button type="button" className="text-button" disabled={steps.length>=80} onClick={() => setSteps(rows => [...rows,{text:'',tools:[]}])}>
        <Plus size={14}/>{kind === 'tool' ? '添加一条用法' : '添加步骤'}</button>
      {error && <p className="notice amber" role="alert">{error}</p>}
      <div className="catalog-edit-actions"><button className="button primary" disabled={!title.trim() || !steps.length || steps.some(row => !row.text.trim())}>
        {busy ? '正在保存…' : item ? '保存新版本' : '创建' + names[kind]}</button>
        <button type="button" className="button secondary" onClick={cancel}>取消</button></div>
    </fieldset></form>;
}

export function CanvasCatalog({ kind, request, entries, query, onSaved, onReview }: {
  kind: WorkflowKind; request: WorkflowRequest; entries?: CatalogItem[]; query: string;
  onSaved: () => void; onReview: (id: string, version: number) => void;
}) {
  const [edit,setEdit]=useState<{item?: CatalogItem}>();
  const needle = query.trim().toLocaleLowerCase();
  const items = (entries ?? []).filter(item => item.kind === kind &&
    (!needle || [item.title, item.purpose].some(text => text.toLocaleLowerCase().includes(needle))));
  const Icon = kind === 'workflow' ? GitBranch : Wrench;
  return <section className="library-catalog" aria-label={names[kind] + '库'}>
    <div className="wf-heading"><p className="wf-muted">{kind === 'tool' ? '记录可以反复调用的操作，例如从计算结果导出一帧 CIF。' :
      '把基础工具编排成步骤。课题的任务类型可以选用这里的工作流版本。'}</p>
      {!edit && <button className="button secondary" disabled={!entries} onClick={() => setEdit({})}><Plus size={15}/>新建{names[kind]}</button>}</div>
    {edit ? <CatalogEditor kind={kind} request={request} item={edit.item} tools={entries?.filter(t => t.kind === 'tool') ?? []}
      done={() => {onSaved();setEdit(undefined);}} cancel={() => setEdit(undefined)}/>
      : items.map(item => <details key={item.id} className="catalog-entry">
        <summary><Icon size={16}/><strong>{item.title}</strong><small>v{item.version} · {item.status==='verified'?'已复核':'草稿'}</small><ChevronDown size={14}/></summary>
        <div>{item.purpose && <p>{item.purpose}</p>}<Steps item={item} request={request}/>
          {item.checks.length > 0 && <details><summary>验收方法</summary><ul>{item.checks.map((check,i) => <li key={i}>{check}</li>)}</ul></details>}
          <div className="wf-toolbar">
            <button className="text-button" onClick={() => setEdit({item})}>修订{names[kind]}</button>
            <button className="text-button" onClick={() => onReview(item.id,item.version)}>版本与复核</button>
          </div>
        </div>
      </details>)}
    {!edit && entries && !items.length && <p className="wf-muted">{needle ? '没有匹配的' + names[kind] + '。' : '尚无' + names[kind] + '。'}</p>}
  </section>;
}

function WorkflowSelection({request, task, onApplied}:Required<Target> & {request:WorkflowRequest}) {
  const catalog=useCatalog(request);
  const [id,setId]=useState('');
  const workflows=(catalog.items ?? []).filter(t => t.kind === 'workflow' && t.steps.length);
  const item=workflows.find(t => t.id === id);
  return <div className="catalog-selection"><ReadState catalog={catalog}/>
    {catalog.items && (workflows.length ? <label>选用的工作流<select value={id} onChange={e => setId(e.target.value)}>
      <option value="">选择工作流…</option>
      {workflows.map(w => <option key={w.id} value={w.id}>{w.title} · v{w.version}{w.status==='draft'?' · 草稿':''}</option>)}</select></label>
      : <p className="muted">到「经验流程库」新建工作流，再回到这里套用。</p>)}
    {item && <><Steps item={item} request={request}/><ApplyButton key={task.id+item.id+item.version} {...{task,item,request,onApplied}}/></>}
  </div>;
}

export function TaskWorkflowPicker({task, request, onApplied, disabled}:Required<Target> & {request:WorkflowRequest; disabled?:boolean}) {
  const [open,setOpen]=useState(false);
  return <>
    {task.librarySource && <div className="canvas-source">来源工作流 <SourceRef source={task.librarySource} request={request}/></div>}
    {!!task.tools?.length && <div className="canvas-source">步骤工具 {task.tools.map(ref => <SourceRef key={ref.entryId} source={ref} request={request}/>)}</div>}
    <details className="inspector-section canvas-picker" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>从工作流添加子任务</summary>
      {open && (disabled ? <p className="muted">当前任务暂不能添加子任务。</p> : <WorkflowSelection key={task.id} {...{task,request,onApplied}}/>)}
    </details></>;
}
