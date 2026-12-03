import { ui } from './interface-language';
import { useState, type FormEvent } from 'react';
import { metricLabels, trackingFieldSchema, type AutoMetric, type TrackingField, type JobMonitor, type TrackingProfile } from './tracking';
import { FieldEditor, emptyField, blankId } from './MonitoringFieldEditor';
import { TrackingLibrary } from './TrackingLibrary';
import { TrackingCheckDialog, type CheckDraft } from './TrackingCheckDialog';
import type { ClusterJob, ClusterRow } from './clusters';

export type TrackingSave = (path: string, body: unknown) => Promise<void>;
const emptyProfile = (): TrackingProfile => ({ id:blankId('type'), name:'', metrics:[], fields:[] });
function TypeForm({ initial, library, rows, save, onSaved, checkDraft }: {
  initial?:TrackingProfile; library:TrackingField[]; rows:ClusterRow[]; save:TrackingSave;
  onSaved:(id:string)=>void; checkDraft:CheckDraft;
}) {
  const [original] = useState(initial ?? null);
  const [draft,setDraft] = useState<TrackingProfile>(()=>structuredClone(initial ?? emptyProfile()));
  const [busy,setBusy] = useState(false), [error,setError] = useState('');
  const [inspecting,setInspecting] = useState(false);
  const [shareNote,setShareNote] = useState('');
  const [filter,setFilter] = useState('');
  const query = filter.trim().toLocaleLowerCase();
  const matches = library.filter(f=>!query || [f.name,f.id,f.source?.file,f.source?.selector].some(v=>v?.toLocaleLowerCase().includes(query)));
  const fieldCount = draft.fields.length+(draft.fieldRefs?.length ?? 0);
  async function shareField(i:number) {
    const item = draft.fields[i];
    if (draft.fields.some((f,j)=>j!==i && f.id===item.id) || draft.metrics.some(id=>id===item.id)) {
      setError(ui("请先为此项使用独立的字段标识，再加入监测项库。")); return;
    }
    const parsed = trackingFieldSchema.safeParse(item);
    if (!parsed.success) { setError(ui("请先补全监测项名称、输出文件和字段。")); return; }
    const existing = library.find(f => f.id === item.id);
    if (existing && JSON.stringify(existing) !== JSON.stringify(parsed.data)) {
      setError(ui("监测项库已有同一标识的其他定义。可在库中编辑，或为此项使用新的标识。"));
      return;
    }
    setBusy(true); setError(''); setShareNote('');
    try {
      if (!existing) await save('library', {field:parsed.data,expected:null});
      setDraft(d => ({...d,fields:d.fields.filter(f=>f.id !== item.id),fieldRefs:[...new Set([...(d.fieldRefs ?? []),item.id])]}));
      setShareNote('已加入监测项库。保存任务类型后，此类型将使用共享定义。');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function submit(event:FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { await save('types', { profile:draft, expected:original }); onSaved(draft.id); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return <><form onSubmit={submit}><fieldset disabled={busy} className="monitor-form">
    <div className="monitor-type-name"><label>{ui("类型名称")}<input required maxLength={80} value={draft.name}
      onChange={e=>setDraft({...draft,name:e.target.value})} placeholder={ui("例如 表面结构优化")}/></label>
      <details className="monitor-key"><summary>{ui("接口标识")}</summary><label>{ui("类型接口标识")}<input required disabled={!!original} value={draft.id}
        onChange={e=>setDraft({...draft,id:e.target.value})}/></label></details></div>
    <h3>{ui("VASP 基础监测项")}</h3><div className="tracking-field-options">{(Object.entries(metricLabels) as [AutoMetric,string][]).map(([key,label])=>
      <label key={key}><input type="checkbox" disabled={draft.fieldRefs?.includes(key)} checked={draft.metrics.includes(key)} onChange={e=>setDraft({...draft,
        metrics:e.target.checked ? [...draft.metrics,key] : draft.metrics.filter(m=>m!==key)})}/>{ui(label)}</label>)}</div>
    {draft.metrics.includes('maxForce') && <details className="monitor-force-help"><summary>{ui("最大力如何计算")}</summary>
      <p>{ui("从 OUTCAR 最近一张完整力表里取可动原子的最大力模长，全固定原子跳过。含逐方向约束或缺少可核对的结构时，此项显示暂无读数。结构收敛状态按 VASP 的停止标记单独显示。")}</p></details>}
    <h3>{ui("组合共享监测项")}</h3>
    {(library.length>=8 || filter) && <div className="monitor-grid"><label>{ui("筛选共享项")}<input type="search" value={filter} placeholder={ui("名称、标识或输出文件")} onChange={e=>setFilter(e.target.value)}/></label></div>}
    {library.length ? <div className="monitor-library-options">{!matches.length && <p>{ui("没有匹配的共享项。")}</p>}{matches.map(f=>{
      const local = draft.fields.some(field=>field.id===f.id) || draft.metrics.some(key=>key===f.id);
      const checked = draft.fieldRefs?.includes(f.id) ?? false;
      return <label key={f.id}><input type="checkbox" aria-label={ui("使用共享项 ")+f.name}
        checked={checked} disabled={!checked && (local || fieldCount>=32)}
        onChange={e=>setDraft({...draft,fieldRefs:e.target.checked ? [...(draft.fieldRefs ?? []),f.id] : draft.fieldRefs?.filter(id=>id!==f.id)})}/>
        <span><strong>{f.name}{f.unit ? '（'+f.unit+'）' : ''}</strong><small>{local?ui("此类型已含相同标识"):f.source ? f.source.file+' → '+f.source.selector : ui("手动填写或脚本更新")}</small></span></label>;
    })}</div> : <p>{ui("展开「管理监测项库」添加第一项，之后各任务类型都能勾选使用。")}</p>}
    <h3>{ui("自定义监测项")}</h3><p>{ui("填写相对于作业目录的文件名，追追会在刷新运行中的 Slurm 作业时读取。需要每个作业有独立目录，文件名可用")} <code>%j</code> {ui("代表作业号。")}</p>
    {draft.fields.map((f,i)=><FieldEditor key={i} value={f} existing={!!original?.fields.some(v=>v.id===f.id)}
      change={patch=>setDraft({...draft, fields:draft.fields.map((item,j)=>i===j ? {...item,...patch} : item)})}
      share={()=>void shareField(i)} remove={()=>setDraft({...draft,fields:draft.fields.filter((_,j)=>j!==i)})}/>)}
    {fieldCount>=32 && <p>{ui("此组合已选满 32 个自定义项。")}</p>}
    <div className="ssh-actions"><button type="button" className="button secondary" disabled={fieldCount>=32}
      onClick={()=>setDraft({...draft,fields:[...draft.fields,emptyField()]})}>{ui("添加监测项")}</button>
      <button type="button" className="button secondary" onClick={()=>{setError('');setInspecting(true);}}>{ui("检查当前组合")}</button>
      <button className="button primary">{busy?ui("保存中…"):ui("保存任务类型")}</button></div>
    {shareNote && <p role="status">{shareNote}</p>}
    {error && <p role="alert" className="notice amber">{error}</p>}
  </fieldset></form>
  {inspecting && <TrackingCheckDialog profiles={[draft]} draft rows={rows} library={library} check={checkDraft} close={()=>setInspecting(false)}/>}</>;
}

export function TrackingTypes({types,library,rows,save,checkDraft}:{
  types:TrackingProfile[]; library:TrackingField[]; rows:ClusterRow[]; save:TrackingSave; checkDraft:CheckDraft;
}) {
  const [id,setId]=useState('go'), [epoch,setEpoch]=useState(0),[note,setNote]=useState('');
  return <details className="tracking-types"><summary>{ui("编辑任务类型与监测项")}</summary>
    <div className="ssh-actions monitor-switch"><label>{ui("编辑哪个类型")}<select aria-label={ui("编辑哪个类型")} value={id} onChange={e=>{setId(e.target.value);setNote('');}}>
      {types.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}{!id && <option value="">{ui("新任务类型")}</option>}</select></label>
      <button className="button secondary" onClick={()=>{setId('');setEpoch(epoch+1);setNote('');}}>{ui("新建类型")}</button></div>
    <TrackingLibrary fields={library} profiles={types} save={save}/>
    <TypeForm library={library} rows={rows} checkDraft={checkDraft} key={id+':'+epoch} initial={types.find(t=>t.id===id)} save={save} onSaved={saved=>{setId(saved);setEpoch(epoch+1);setNote('已保存。刷新主机的作业列表可读取最新值。');}}/>
    {note && <p role="status">{note}</p>}
    <details className="monitor-api"><summary>{ui("本机 API")}</summary><p>{ui("类型和字段定义")} <code>GET /api/v1/tracking/types</code></p>
      <p>{ui("作业和最近读数")} <code>GET /api/v1/tracking/jobs</code></p>
      <p>{ui("共享字段")} <code>GET /api/v1/tracking/library</code> {ui("· 检查组合")} <code>POST /api/v1/tracking/check</code></p>
      <p>{ui("向类型或作业路径发送 JSON 可以更新定义或作业设置。「编辑监测」中可复制作业请求示例。")}</p></details>
  </details>;
}

export function JobMonitorEditor({job,host,types,saved,save,close}:{job:ClusterJob;host:string;types:TrackingProfile[];saved?:JobMonitor;save:TrackingSave;close:()=>void}) {
  const [choice,setChoice]=useState(saved?.typeId ?? '');
  const [changes,setChanges]=useState<Record<string,string>>({});
  const [busy,setBusy]=useState(false), [error,setError]=useState(''),[copy,setCopy]=useState('');
  const profile=types.find(t=>t.id===(choice || job.calculation?.type));
  const manualFields=profile?.fields.filter(f=>!f.source) ?? [];
  const fileFields=profile?.fields.filter(f=>f.source) ?? [];
  const stored=(field:string) => saved?.readings.find(r=>r.profile===profile?.id && r.field===field)?.value;
  const ref={host,jobId:job.id,submittedAt:job.submittedAt};
  function body(example: boolean) {
    const values:Record<string,string|number|null>={};
    for (const f of manualFields) {
      if (!Object.hasOwn(changes,f.id)) {
        if (example) values[f.id]=stored(f.id) ?? (f.kind==='number'?0:'示例');
        continue;
      }
      const text=changes[f.id].trim();
      values[f.id]=!text ? null : f.kind==='number' ? Number(text) : text;
      if (f.kind==='number' && text && !Number.isFinite(values[f.id])) throw Error(ui("请填写有效数值：")+f.name);
    }
    return {...ref,typeId:choice || null,...(profile && Object.keys(values).length>0 ? {valuesFor:profile.id,values} : {})};
  }
  return <form className="monitor-job-editor" onSubmit={async e=>{e.preventDefault();setError('');setBusy(true);
    try {await save('jobs',body(false));close();} catch(e){setError((e as Error).message);} finally{setBusy(false);}
  }}><fieldset className="monitor-form" disabled={busy}><div className="monitor-grid">
    <label>{ui("此作业的任务类型")}<select aria-label={ui("此作业的任务类型")} value={choice} onChange={e=>{setChoice(e.target.value);setChanges({});setCopy('');}}>
      <option value="">{ui("自动识别")}{job.calculation?.type ? ' · '+(types.find(t=>t.id===job.calculation?.type)?.name ?? '') : ''}</option>
      {types.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
    {manualFields.map(f=><label key={f.id}>{f.name}{f.unit?'（'+f.unit+'）':''}<input type={f.kind==='number'?'number':'text'} step={f.kind==='number'?'any':undefined} maxLength={512}
      value={changes[f.id] ?? (stored(f.id) ?? '')} placeholder={ui("暂未填写")} onChange={e=>setChanges({...changes,[f.id]:e.target.value})}/></label>)}</div>
    {fileFields.length>0 && <div className="monitor-source-list"><h3>{ui("刷新时自动读取")}</h3><ul>{fileFields.map(f=>
      <li key={f.id}>{f.name} · <code>{f.source!.file}</code> → <code>{f.source!.selector}</code></li>)}</ul></div>}
    <div className="ssh-actions"><button className="button primary">{ui("保存监测")}</button><button type="button" className="button secondary" onClick={close}>{ui("取消")}</button>
      <button type="button" className="text-button" onClick={async()=>{try{
        const text=JSON.stringify(body(true),null,2);
        try {await navigator.clipboard.writeText(text); setCopy('已复制 JSON，可发送到 POST /api/v1/tracking/jobs。');} catch{setCopy(text);}
      }catch(e){setError((e as Error).message);}}}>{ui("复制 API 请求示例")}</button></div>
    {copy && <pre role="status">{copy}</pre>}{error && <p role="alert" className="notice amber">{error}</p>}
  </fieldset></form>;
}
