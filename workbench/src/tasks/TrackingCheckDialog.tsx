import { ui } from './interface-language';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { clusterLabel, type ClusterJob, type ClusterRow } from './clusters';
import { profileSchema, resolveProfile, type TrackingField, type TrackingProfile } from './tracking';
import type { TrackingCheckInput, TrackingCheckResult } from './tracking-check';
import { jobRefKey, type JobRef } from './types';

export type CheckDraft = (input:TrackingCheckInput)=>Promise<TrackingCheckResult>;
export interface CheckSelection { host?:string; job?:JobRef; type?:string }
interface Props {
  profiles:TrackingProfile[];
  library:TrackingField[];
  rows:ClusterRow[];
  draft?:boolean;
  initial?:CheckSelection;
  check:CheckDraft;
  close:()=>void;
}

function firstJob(host?:ClusterRow, type?:string) {
  const jobs = host?.observation?.jobs?.sample ?? [];
  const active = (j:ClusterJob)=>!!j.submittedAt && /^(RUNNING|COMPLETING)$/.test(j.state);
  return jobs.find(j=>active(j) && j.calculation?.type===type) ?? jobs.find(active) ?? jobs[0];
}
function keyOf(host:string,job?:ClusterJob) {
  return job ? jobRefKey({host,jobId:job.id,submittedAt:job.submittedAt}) : '';
}

function CheckTable({result}:{result:TrackingCheckResult}) {
  return <div className="monitor-inspection-results" aria-live="polite">
    <div className="monitor-inspection-summary">
      <strong>{result.status==='checked' ? ui("本次读到 ")+result.items.filter(i=>i.status==='read').length+' / '+result.items.length+ui(" 项") : ui("此次检查未能读取")}</strong>
      <time dateTime={result.checkedAt}>{new Date(result.checkedAt).toLocaleString(undefined,{hour12:false})}</time>
    </div>
    <p>{clusterLabel(result.host)} {ui("· 作业")} {result.jobId}{result.state?' · '+result.state:''}</p>
    {result.directory && <p className="monitor-directory">{ui("工作目录")}　<code>{result.directory}</code></p>}
    {result.issue && <p className="notice amber">{result.issue}</p>}
    <div className="monitor-inspection-scroll"><table><thead><tr>
      <th scope="col">{ui("监测项")}</th><th scope="col">{ui("来源与字段")}</th><th scope="col">{ui("读取结果")}</th>
    </tr></thead><tbody>{result.items.map(item=><tr key={item.source+':'+item.id}>
      <th scope="row">{item.name}</th>
      <td>{item.file ? <code>{item.file}</code> : item.source==='manual'?ui("手动或脚本"):item.source==='vasp'?ui("VASP 输出"):ui("作业输出")}
        {item.selector && <small>{item.selector}</small>}</td>
      <td>{item.value !== undefined ? <strong>{String(item.value)}{item.unit?' '+item.unit:''}</strong>
        : <span className="monitor-missing">{item.issue || (item.status==='manual' ? ui("手动或脚本更新") : ui("暂无读数"))}</span>}</td>
    </tr>)}</tbody></table></div>
  </div>;
}

export function TrackingCheckDialog({profiles,library,rows,draft,initial,check,close}:Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const preferredHost = rows.find(r=>r.id===(initial?.job?.host ?? initial?.host)) ??
    rows.find(r=>!r.paused && r.observation?.scheduler==='Slurm' && firstJob(r,initial?.type)?.submittedAt) ??
    rows.find(r=>r.observation?.scheduler==='Slurm') ?? rows[0];
  const [host,setHost] = useState(preferredHost?.id ?? '');
  const [jobKey,setJobKey] = useState(()=>initial?.job ? jobRefKey(initial.job) : keyOf(host,firstJob(preferredHost,initial?.type ?? profiles[0]?.id)));
  const [type,setType] = useState(initial?.type ?? profiles[0]?.id ?? '');
  const row = rows.find(r=>r.id===host);
  const jobs = row?.observation?.jobs?.sample ?? [];
  const job = jobs.find(j=>keyOf(host,j)===jobKey);
  const profile = profiles.find(p=>p.id===type);
  const validated = profileSchema.safeParse(draft && profile && !profile.name.trim() ? {...profile,name:'未命名草稿'} : profile);
  let invalid = '';
  let effective:TrackingProfile|undefined;
  if (!validated.success) {
    const first = validated.error.issues[0];
    const fieldIndex = first.path[0]==='fields' && typeof first.path[1]==='number' ? first.path[1]+1 : null;
    invalid = fieldIndex ? '请返回编辑器，检查第 '+fieldIndex+' 个自定义项的名称、标识、输出文件和字段。' : '请先在编辑器里补全类型和监测项定义。';
  } else {
    try { effective=resolveProfile(validated.data,library); }
    catch(e){ invalid=(e as Error).message; }
  }
  const count = (effective?.metrics.length ?? 0)+(effective?.fields.length ?? 0);
  const problem = invalid || (!count ? '此组合还没有监测项。请先在类型中选择监测项。'
    : !row ? '请先在超算资源中添加主机并读取作业。'
    : row.paused ? '此主机已暂停监测。启用后可以检查。'
    : !row.observation ? '请先在任务追踪中刷新这台主机的作业。'
    : row.observation.scheduler!=='Slurm' ? '此主机暂不支持按 Slurm 作业检查输出。'
    : !jobs.length ? '该主机的最近一次快照中没有作业。'
    : !job ? '当前作业已离开队列快照。请选择其他作业。'
    : !job.submittedAt ? '请先刷新主机作业，取得作业提交时间。' : '');
  const signature = JSON.stringify([type,validated.success && validated.data,effective,host,jobKey,job?.directory,problem]);
  const [attempt,setAttempt] = useState<{signature:string;pending:boolean;result?:TrackingCheckResult;error?:string}>();
  const sequence = useRef(0);
  const visible = attempt?.signature===signature ? attempt : undefined;
  useEffect(()=>{
    const view=dialog.current;
    if (!view) return;
    view.showModal();
    return ()=>{sequence.current++;if(view.open)view.close();};
  },[]);
  async function inspect() {
    if (!validated.success || !job?.submittedAt || problem) return;
    const seq=++sequence.current;
    const input={host,jobId:job.id,submittedAt:job.submittedAt,profile:validated.data};
    setAttempt({signature,pending:true});
    try {
      const result=await check(input);
      if (seq !== sequence.current) return;
      if (result.host!==input.host || result.jobId!==input.jobId || result.submittedAt!==input.submittedAt) throw Error(ui("返回的作业与当前选择不符，请重新检查。"));
      setAttempt({signature,pending:false,result});
    } catch(e){if(seq===sequence.current)setAttempt({signature,pending:false,error:(e as Error).message});}
  }
  function clearAttempt(){sequence.current++;setAttempt(undefined);}
  return createPortal(<dialog ref={dialog} className="monitor-inspection" aria-labelledby="tracking-check-title"
    onCancel={event=>{event.preventDefault();close();}}>
    <header className="monitor-inspection-heading"><h2 id="tracking-check-title">{ui("监测检查窗口")}</h2>
      <button type="button" className="icon-button" aria-label={ui("关闭检查窗口")} onClick={close}><X size={19}/></button></header>
    <p>{draft?ui("检查当前草稿会按所选作业的实际输出试读一次。"):ui("选择监测类型与作业，试读当前输出文件并核对字段。")}</p>
    {draft ? <p className="monitor-inspection-draft">{profile?.name || ui("未命名草稿")} · {count} {ui("项")}</p>
      : <div className="monitor-grid"><label>{ui("监测类型")}<select value={type} aria-label={ui("检查类型")} onChange={e=>{clearAttempt();setType(e.target.value);}}>
        {profiles.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label></div>}
    <div className="monitor-grid">
      <label>{ui("主机")}<select value={host} aria-label={ui("检查主机")} onChange={e=>{clearAttempt();setHost(e.target.value);
        setJobKey(keyOf(e.target.value,firstJob(rows.find(r=>r.id===e.target.value),type)));}}>
        {!rows.some(r=>r.id===host) && <option value={host}>{host || ui("暂无主机")}</option>}
        {rows.map(r=><option key={r.id} value={r.id}>{clusterLabel(r.id)}</option>)}</select></label>
      <label>{ui("作业")}<select value={jobKey} aria-label={ui("检查作业")} onChange={e=>{clearAttempt();setJobKey(e.target.value);}}>
        {!job && <option value={jobKey}>{jobKey?ui("已离开队列快照"):ui("暂无作业")}</option>}
        {jobs.map(j=><option key={keyOf(host,j)} value={keyOf(host,j)}>{j.id} · {j.name || j.state} · {j.state}</option>)}</select></label>
    </div>
    <div className="monitor-inspection-actions"><button type="button" className="button primary" disabled={!!problem||visible?.pending}
      onClick={()=>void inspect()}>{visible?.pending ? ui("正在检查…") : visible ? ui("重新检查") : ui("开始检查")}</button>
      {problem && <span role="status">{problem}</span>}{visible?.pending && <span role="status">{ui("正在核对远端队列和文件…")}</span>}</div>
    {visible?.error && <p role="alert" className="notice amber">{visible.error}</p>}
    {visible?.result && <CheckTable result={visible.result}/>}
  </dialog>,document.body);
}
