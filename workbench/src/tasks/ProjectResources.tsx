import { ui } from './interface-language';
import { useEffect, useId, useState } from 'react';
import { Activity, FolderOpen, Server, X } from 'lucide-react';
import { clusterLabel, isFresh, type ClusterRow, type MonitorSnapshot } from './clusters';
import { ClusterReadings } from './ClusterReadings';
import { taskLocations, trackingProgress } from './JobTracking';
import { projectJobs, type ProjectDirectory, type ProjectResource } from './project-resources';
import type { DirectoryListing } from './storage';
import { metricLabels, profiles } from './tracking';
import { jobRefKey, type JobRef, type Operation, type Task, type Workspace } from './types';
import './project-resources.css';

type Request = <T>(path:string, body?:unknown) => Promise<T>;
interface Props {
  project:Task;
  workspace:Workspace;
  request:Request;
  commit:(operation:Operation) => Promise<void>;
  onFolder:(directory:ProjectDirectory) => void;
  onCluster:(host:string) => void;
  onTracking:(host:string, projectId?:string, job?:JobRef) => void;
}
const hostName = (id:string) => id === 'local' ? '本机' : clusterLabel(id);
const stamp = (time:string) => new Date(time).toLocaleString(undefined,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});

function rowSummary(row?:ClusterRow) {
  if (!row) return '未在监测列表';
  const o = row.observation;
  if (!o) return row.paused ? '已暂停监测' : '尚未检查';
  const availability = o.connected ? o.scheduler === 'direct' ? ui("直接运行") : o.scheduler ?? ui("队列待确认") : ui("上次未能连接");
  return [availability, '上次检查 ' + stamp(o.checkedAt), row.paused ? '监测已暂停' : !isFresh(o) ? '记录已过期' : ''].filter(Boolean).join(' · ');
}

function DirectoryForm({request,hosts,submit,busy}:{
  request:Request; hosts:string[]; submit:(resource:ProjectResource) => Promise<boolean>; busy:boolean;
}) {
  const [host,setHost]=useState('local'), [path,setPath]=useState('');
  const [paths,setPaths]=useState<string[]>([]), [error,setError]=useState('');
  const listId=useId();
  useEffect(()=>{
    let active=true;
    setPaths([]);setError('');
    request<DirectoryListing[]>('storage/'+encodeURIComponent(host)).then(items=>{
      if (active) setPaths(items.map(item=>item.path));
    }).catch(reason=>{if(active) setError(reason.message);});
    return ()=>{active=false;};
  },[host,request]);
  async function add() {
    if(await submit({kind:'directory',host,path})) setPath('');
  }
  return <form className="topic-resource-form" onSubmit={e=>{e.preventDefault();void add();}}>
    <label>{ui("目录位置")}<select value={host} onChange={e=>{setHost(e.target.value);setPath('');}}>
      {hosts.map(id=><option key={id} value={id}>{hostName(id)}</option>)}</select></label>
    {paths.length > 0 && <label>{ui("已登记的目录")}<select value={paths.includes(path)?path:''} onChange={e=>setPath(e.target.value)}>
      <option value="">{ui("选择目录…")}</option>{paths.map(item=><option key={item}>{item}</option>)}</select></label>}
    <label htmlFor={listId}>{ui("完整目录路径")}</label><input id={listId} value={path} onChange={e=>setPath(e.target.value)} placeholder={host==='local'?'/Users/…':'/work/…'} required/>
    {error && <p role="alert">{ui("目录清单暂不可用，可填写完整路径。")}{error}</p>}
    <button className="button secondary small-button" disabled={busy || !path.startsWith('/')}>{ui("绑定目录")}</button>
  </form>;
}

export function ProjectResources({project,workspace,request,commit,onFolder,onCluster,onTracking}:Props) {
  const [rows,setRows]=useState<ClusterRow[]>([]);
  const [storageHosts,setStorageHosts]=useState<string[]>([]);
  const [monitorError,setMonitorError]=useState(''), [storageError,setStorageError]=useState('');
  const [error,setError]=useState(''), [busy,setBusy]=useState(false);
  const [editingHost,setEditingHost]=useState(false), [editingDir,setEditingDir]=useState(false), [linking,setLinking]=useState(false);
  const [host,setHost]=useState(''), [jobChoice,setJobChoice]=useState(''), [taskChoice,setTaskChoice]=useState('');
  const [reload,setReload]=useState(0);
  useEffect(()=>{
    let active=true, pending=false;
    async function load() {
      if(pending) return;
      pending=true;
      try{
        const snapshot=await request<MonitorSnapshot>('clusters/monitor');
        if(active) {setRows(snapshot.rows);setMonitorError('');}
      } catch(reason) {if(active) setMonitorError((reason as Error).message);}
      finally {pending=false;}
    }
    void load();
    const tick=window.setInterval(()=>{if(!document.hidden) void load();},15000);
    return ()=>{active=false;window.clearInterval(tick);};
  },[request,reload]);
  useEffect(()=>{
    if(!editingDir) return;
    let active=true;
    request<string[]>('storage/hosts').then(items=>{if(active) {setStorageHosts(items);setStorageError('');}})
      .catch(reason=>{if(active) setStorageError(reason.message);});
    return ()=>{active=false;};
  },[request,editingDir,reload]);

  const {hosts=[],directories=[]}=project.projectResources ?? {};
  const jobs=projectJobs(workspace,project.id,rows);
  const allHosts=[...new Set([...hosts,...jobs.map(item=>item.link.host)])];
  const hostChoices=rows.filter(row=>!hosts.includes(row.id));
  const locations=[...new Set(['local',...storageHosts,...rows.map(row=>row.id)])];
  const byHost=new Map(rows.map(row=>[row.id,row]));
  const taskMap=new Map(workspace.tasks.map(task=>[task.id,task]));
  const scopedTasks=[...taskLocations(workspace.tasks)].filter(([,location])=>location.project.id===project.id);
  const monitoring=new Map((workspace.jobMonitors ?? []).map(record=>[jobRefKey(record),record]));
  const types=profiles(workspace);
  const assigned=new Set((workspace.jobLinks ?? []).map(jobRefKey));
  const available=linking ? rows.flatMap(row=>(row.observation?.jobs?.sample ?? [])
    .filter(job=>row.observation?.scheduler !== 'Slurm' || !!job.submittedAt).map(job=>({
      ref:{host:row.id,jobId:job.id,submittedAt:job.submittedAt}, name:job.name,
    }))).filter(item=>!assigned.has(jobRefKey(item.ref))) : [];
  const candidate=available.find(item=>jobRefKey(item.ref)===jobChoice);

  async function change(op:Operation) {
    if(busy) return false;
    setBusy(true);setError('');
    try {await commit(op);return true;}
    catch(reason){setError((reason as Error).message);return false;}
    finally{setBusy(false);}
  }
  const binding=(resource:ProjectResource,action:'add'|'remove')=>change({type:'editProjectResource',projectId:project.id,action,resource});
  async function link() {
    if(!candidate || !scopedTasks.some(([id])=>id===taskChoice)) return;
    if(await change({type:'linkJob', ...candidate.ref, name:candidate.name, taskId:taskChoice})){
      setLinking(false);setJobChoice('');setTaskChoice('');
    }
  }
  return <section className="topic-resources" aria-label={ui("课题资源")}>
    {error && <p className="notice amber" role="alert">{error}</p>}
    {monitorError && <p className="notice amber" role="alert">{ui("未能读取主机快照。")}{monitorError} <button className="text-button" onClick={()=>setReload(n=>n+1)}>{ui("重试")}</button></p>}
    <div className="topic-resource-pair">
      <section><header><h3><FolderOpen size={17}/>{ui("存储目录")}</h3>
        <button className="text-button" aria-expanded={editingDir} onClick={()=>setEditingDir(!editingDir)}>{editingDir?ui("收起"):ui("添加目录")}</button></header>
        {directories.length ? <ul>{directories.map(ref=><li key={JSON.stringify(ref)}>
          <div><strong>{hostName(ref.host)}</strong><button className="topic-resource-path" onClick={()=>onFolder(ref)}>{ref.path}</button></div>
          <button className="icon-button" disabled={busy} aria-label={ui("解除目录绑定 ")+ref.host+' '+ref.path} title={ui("解除目录绑定")} onClick={()=>void binding({kind:'directory',...ref},'remove')}><X size={14}/></button>
        </li>)}</ul> : <p className="muted">{ui("还没有绑定目录。")}</p>}
        {editingDir && <>{storageError && <p role="alert">{storageError}</p>}
          <DirectoryForm request={request} hosts={locations} submit={ref=>binding(ref,'add')} busy={busy}/></>}
      </section>
      <section><header><h3><Server size={17}/>{ui("计算资源")}</h3>
        <button className="text-button" aria-expanded={editingHost} onClick={()=>setEditingHost(!editingHost)}>{editingHost?ui("收起"):ui("选择超算")}</button></header>
        {allHosts.length ? <ul>{allHosts.map(id=>{const row=byHost.get(id);return <li key={id}>
          <div>{row ? <button className="topic-resource-host" onClick={()=>onCluster(id)}>{hostName(id)}</button> : <strong>{hostName(id)}</strong>}
            <small>{hosts.includes(id)?ui("课题已绑定"):ui("来自关联作业")} · {rowSummary(row)}</small>
            {row?.observation && <ClusterReadings observation={row.observation}/>}</div>
          {hosts.includes(id) && <button className="icon-button" disabled={busy} aria-label={ui("解除超算绑定 ")+id} title={ui("解除超算绑定")} onClick={()=>void binding({kind:'host',host:id},'remove')}><X size={14}/></button>}
        </li>;})}</ul> : <p className="muted">{ui("还没有绑定超算。")}</p>}
        {editingHost && <form className="topic-resource-form" onSubmit={async e=>{
          e.preventDefault();if(await binding({kind:'host',host},'add')) {setHost('');setEditingHost(false);}
        }}><label>{ui("已登记的超算")}<select value={host} onChange={e=>setHost(e.target.value)}>
          <option value="">{ui("选择超算…")}</option>{hostChoices.map(row=><option key={row.id} value={row.id}>{hostName(row.id)}</option>)}</select></label>
          <div><button className="button secondary small-button" disabled={!hostChoices.some(row=>row.id===host)||busy}>{ui("绑定超算")}</button>
          <button type="button" className="text-button" onClick={()=>onCluster('')}>{ui("管理超算")}</button></div></form>}
      </section>
    </div>
    <section className="topic-resource-jobs"><header><h3><Activity size={17}/>{ui("任务监测")} <small>{jobs.length} {ui("个关联作业")}</small></h3>
      <button className="text-button" aria-expanded={linking} onClick={()=>setLinking(!linking)}>{linking?ui("收起"):ui("关联队列作业")}</button></header>
      {linking && <form className="topic-resource-form" onSubmit={e=>{e.preventDefault();void link();}}>
        <label>{ui("尚未关联的作业")}<select value={jobChoice} onChange={e=>setJobChoice(e.target.value)}><option value="">{ui("选择队列作业…")}</option>
          {available.map(item=><option key={jobRefKey(item.ref)} value={jobRefKey(item.ref)}>{hostName(item.ref.host)} · {item.ref.jobId} · {item.name ?? ui("未命名")}{item.ref.submittedAt ? ' · '+item.ref.submittedAt : ''}</option>)}</select></label>
        <label>{ui("关联到本课题任务")}<select value={taskChoice} onChange={e=>setTaskChoice(e.target.value)}><option value="">{ui("选择任务…")}</option>
          {scopedTasks.map(([id,location])=><option key={id} value={id}>{location.path || location.project.title+ui("（总任务）")}</option>)}</select></label>
        <div><button className="button secondary small-button" disabled={busy||!candidate||!taskChoice}>{ui("保存作业关联")}</button>
          <button type="button" className="text-button" onClick={()=>onTracking('')}>{ui("查看主机队列")}</button></div>
      </form>}
      {!jobs.length && <p className="muted">{ui("关联队列中的作业后，这里会显示它对应的任务、队列状态和计算读数。")}</p>}
      {!!jobs.length && <ul>{jobs.map(({link,job,row})=>{
        const record=monitoring.get(jobRefKey(link));
        const profile=types.find(t=>t.id===(record?.typeId ?? job?.calculation?.type));
        const sample = job ?? {id:link.jobId,state:'未列入当前快照'};
        return <li key={jobRefKey(link)}><div>
          <strong>{taskMap.get(link.taskId)?.title} · {hostName(link.host)} / {link.jobId}</strong>
          <small>{job ? job.state + (row?.observation ? ' · ' + stamp(row.observation.checkedAt) + (!isFresh(row.observation) ? ui("（已过期）") : '') : '') : ui("未列入当前快照")}{profile && ' · ' + profile.name}</small>
          <details><summary>{ui("计算读数")}</summary>{trackingProgress(sample,Object.keys(metricLabels),row?.observation ?? null,profile,record)}</details>
          {job?.directory && <button className="topic-resource-path" onClick={()=>onFolder({host:link.host,path:job.directory!})}>{job.directory}</button>}
        </div><button className="text-button" onClick={()=>onTracking(link.host,project.id,link)}>{ui("打开追踪")}</button></li>;
      })}</ul>}
    </section>
  </section>;
}
