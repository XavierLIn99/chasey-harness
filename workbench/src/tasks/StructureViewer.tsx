import { ui } from './interface-language';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Box, Download, Pause, Play, X } from 'lucide-react';
import { clusterLabel, type ClusterRow } from './clusters';
import { refKey, refLabel, type FolderIndex } from './file-plan';
import type { StructureFile, StructureInput, StructureResult, StructureSource } from './structure-types';
import { displacedPositions, frameCif, vibrationXyz } from './structure-export';
import { StructureScene } from './StructureScene';
import './structure-view.css';

type JobSource = Extract<StructureSource,{kind:'job'}>;
type SourceKind = StructureSource['kind'];
const names:StructureFile[]=['POSCAR','CONTCAR','XDATCAR','OUTCAR'];
const keyForJob = (source:JobSource)=>JSON.stringify([source.host,source.jobId,source.submittedAt]);
async function localApi<T>(endpoint:string, input?:unknown, signal?:AbortSignal):Promise<T> {
  const response=await fetch('/api/'+endpoint,input===undefined ? {signal} : {
    method:'POST',headers:{'Content-Type':'application/json','X-Chasey-Client':'task-canvas'},body:JSON.stringify(input),signal,
  });
  const body=await response.json();
  if(!response.ok)throw Error(typeof body.error==='string'?body.error:ui("读取失败，请重新尝试。"));
  return body;
}

function DownloadStructure({label,make}:{label:string;make:()=>{name:string;text:string}}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  async function download(){
    setBusy(true);setError('');
    try{
      const item=make();
      const {url}=await localApi<{url:string}>('v1/structures/exports',item);
      if(!mounted.current)return;
      const link=document.createElement('a');link.href=url;link.download=item.name;
      document.body.appendChild(link);link.click();link.remove();
    }catch(e){if(mounted.current)setError((e as Error).message);}
    finally{if(mounted.current)setBusy(false);}
  }
  return <div className="structure-download"><button type="button" className="button secondary" onClick={()=>void download()} disabled={busy}><Download size={15}/>{busy?ui("准备文件…"):label}</button>
    {error && <small role="alert">{error}</small>}</div>;
}

function Preview({data,sourceName,select,busy}:{data:StructureResult;sourceName:string;select:(selection:{frame?:string;mode?:number})=>void;busy:boolean}){
  const [amplitude,setAmplitude]=useState(.25),[count,setCount]=useState(24),[fps,setFps]=useState(12);
  const [frame,setFrame]=useState(0),[playing,setPlaying]=useState(false);
  const mode=data.modes.find(m=>m.index===data.selectedMode);
  const geometry=data.structure;
  const vectors=data.vectors;
  const hasVectors=!!mode && !!geometry && vectors?.length===geometry.symbols.length && vectors.some(v=>Math.hypot(...v)>0);
  useEffect(()=>{setPlaying(false);setFrame(0);},[data]);
  const frameOptions=useMemo(()=>data.frames.map(f=><option key={f.id} value={f.id}>{f.label}</option>),[data.frames]);
  const modeOptions=useMemo(()=>data.modes.map(m=><option key={m.index} value={m.index}>{m.index} · {m.frequencyCm} cm⁻¹ · {m.imaginary?ui("虚频"):ui("实频")}</option>),[data.modes]);
  const active=playing && hasVectors && !busy;
  useEffect(()=>{
    if(!active)return;
    const timer=window.setInterval(()=>setFrame(n=>(n+1)%count),1000/fps);
    return ()=>window.clearInterval(timer);
  },[active,count,fps]);
  const points=useMemo(()=>{
    if(!geometry) return [];
    return hasVectors && vectors ? displacedPositions(geometry.cartesian,vectors,amplitude,2*Math.PI*frame/count) : geometry.cartesian;
  },[geometry,vectors,hasVectors,amplitude,frame,count]);
  const safe=(s:string)=>s.replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,48);
  const label=mode ? (sourceName+'-mode-'+mode.index+'-'+(mode.imaginary?'imag':'real')+'-'+Number(mode.frequencyCm.toFixed(2))+'cm-1') : (sourceName+'-'+(data.selectedFrame || 'structure'));
  return <div className="structure-preview">
    <div className="structure-picker">
      {data.frames.length>0 && <label>{ui("结构帧")}<select aria-label={ui("选择结构帧")} disabled={busy} value={mode?'':data.selectedFrame ?? ''} onChange={e=>select({frame:e.target.value})}>
        {(mode || !data.selectedFrame) && <option value="" disabled>{ui("选择一帧")}</option>}{frameOptions}</select></label>}
      <label>{ui("振动模式")}<select aria-label={ui("选择振动模式")} disabled={!data.modes.length||busy} value={mode?.index ?? ''} onChange={e=>select({mode:Number(e.target.value)})}>
        <option value="" disabled>{data.modes.length?ui("选择模式"):ui("未读到完整模式")}</option>{modeOptions}</select></label>
    </div>
    {geometry && <StructureScene structure={geometry} positions={points}/>}
    {geometry && <p className="structure-caption">{mode?ui("OUTCAR · 模式 ")+mode.index+' · '+mode.frequencyCm+' cm⁻¹ · '+(mode.imaginary?ui("虚频"):ui("实频")):(data.frames.find(f=>f.id===data.selectedFrame)?.label ?? ui("结构"))} · {geometry.symbols.length} {ui("个原子")}</p>}
    {hasVectors && <fieldset className="structure-motion"><legend>{ui("模式动画")}</legend>
      <div className="structure-motion-rail"><button type="button" className="button secondary" aria-label={playing?ui("暂停振动动画"):ui("播放振动动画")} onClick={()=>setPlaying(v=>!v)}>{playing?<Pause size={15}/>:<Play size={15}/>} {playing?ui("暂停"):ui("播放")}</button>
        <input aria-label={ui("振动动画帧")} type="range" min={0} max={count-1} value={frame} onChange={e=>{setPlaying(false);setFrame(Number(e.target.value));}}/>
        <output>{ui("第")} {frame+1} / {count} {ui("帧")}</output></div>
      <div className="structure-picker">
        <label>{ui("最大显示位移")}<select aria-label={ui("最大显示位移")} value={amplitude} onChange={e=>setAmplitude(Number(e.target.value))}>{[.1,.25,.5,1].map(a=><option key={a} value={a}>{a} Å</option>)}</select></label>
        <label>{ui("每周期帧数")}<select value={count} onChange={e=>{setCount(Number(e.target.value));setFrame(0);}}>{[16,24,32,48].map(n=><option key={n}>{n}</option>)}</select></label>
        <label>{ui("播放速度")}<select value={fps} onChange={e=>setFps(Number(e.target.value))}>{[6,12,24].map(n=><option key={n} value={n}>{n} {ui("帧 / 秒")}</option>)}</select></label>
      </div><p>{ui("以该模式的平衡坐标为中心往复播放。显示位移和播放速度可自行调节。")}</p>
    </fieldset>}
    {mode && !hasVectors && <p className="notice amber">{ui("该模式缺少完整的位移向量。")}</p>}
    {geometry && !busy && <div className="structure-export-actions">
      {active ? <span>{ui("暂停动画后可下载当前帧 CIF。")}</span> : <DownloadStructure label={ui("下载当前帧 CIF")} make={()=>{const stem=safe(label)+(mode?'-frame-'+(frame+1):'');
        return {name:stem+'.cif',text:frameCif(geometry,points,stem)};}}/>}
      {mode && hasVectors && vectors && <DownloadStructure label={ui("下载振动动画 XYZ")} make={()=>({name:safe(label)+'.xyz',text:vibrationXyz(geometry,vectors,mode,amplitude,count)})}/>}
    </div>}
    {data.warnings.length>0 && <ul className="structure-warnings">{data.warnings.map((msg,i)=><li key={i}>{msg}</li>)}</ul>}
  </div>;
}

export function StructureViewer({rows,initial,close}:{rows:ClusterRow[];initial?:JobSource;close:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const pending=useRef<AbortController|null>(null);
  const jobs=rows.filter(row=>!row.paused && row.observation?.scheduler==='Slurm').flatMap(row=>
    (row.observation?.jobs?.sample ?? []).filter(j=>j.submittedAt && j.directory).map(j=>({
      source:{kind:'job' as const,host:row.id,jobId:j.id,submittedAt:j.submittedAt!},name:j.name ?? '',state:j.state,
    })));
  const [kind,setKind]=useState<SourceKind>(initial?'job':'files');
  const [jobKey,setJobKey]=useState(initial?keyForJob(initial):jobs[0]?keyForJob(jobs[0].source):'');
  const [folders,setFolders]=useState<FolderIndex['locations']>([]),[folderKey,setFolderKey]=useState('');
  const [foldersLoaded,setFoldersLoaded]=useState(false),[foldersError,setFoldersError]=useState('');
  const [localFiles,setLocalFiles]=useState<File[]>([]);
  const [source,setSource]=useState<StructureSource|null>(null),[data,setData]=useState<StructureResult|null>(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const job=jobs.find(j=>keyForJob(j.source)===jobKey),folder=folders.find(f=>refKey(f)===folderKey);
  async function run(input:StructureInput,controller?:AbortController){
    const active=controller ?? new AbortController();
    if(!controller){pending.current?.abort();pending.current=active;}
    setBusy(true);setError('');
    try {
      const result=await localApi<StructureResult>('v1/structures/read',input,active.signal);
      if(active.signal.aborted)return;
      setSource(input.source);setData(result);
    }catch(e){if(!active.signal.aborted)setError((e as Error).message);}
    finally{if(!active.signal.aborted)setBusy(false);}
  }
  function reset(){
    pending.current?.abort();setSource(null);setData(null);setError('');setBusy(false);
  }
  useEffect(()=>{
    const view=dialog.current;view?.showModal();
    if(initial)void run({source:initial});
    return ()=>{pending.current?.abort();if(view?.open)view.close();};
  },[]);
  useEffect(()=>{
    if(kind!=='folder')return;
    const controller=new AbortController();
    setFoldersLoaded(false);setFoldersError('');
    void localApi<FolderIndex>('file-index',undefined,controller.signal).then(index=>{
      if(controller.signal.aborted)return;
      setFolders(index.locations);setFolderKey(previous=>index.locations.some(f=>refKey(f)===previous)?previous:index.locations[0]?refKey(index.locations[0]):'');
    }).catch(e=>{if(!controller.signal.aborted)setFoldersError(e.message);})
      .finally(()=>{if(!controller.signal.aborted)setFoldersLoaded(true);});
    return ()=>controller.abort();
  },[kind]);
  async function read(){
    if(kind==='job' && job){await run({source:job.source});return;}
    if(kind==='folder' && folder){await run({source:{kind:'folder',host:folder.host,path:folder.path}});return;}
    if(kind!=='files'||!localFiles.length)return;
    pending.current?.abort();const controller=new AbortController();pending.current=controller;
    setError('');setBusy(true);
    try{
      if(localFiles.reduce((sum,f)=>sum+f.size,0)>8*1024*1024)throw Error(ui("本次文件超过 8 MiB。请在「文件夹」中读取计算目录，再从「已登记目录」打开。"));
      const files:Partial<Record<StructureFile,string>>={};
      for(const file of localFiles){
        const key=file.name.replace(/\.(?:txt|vasp)$/i,'').toUpperCase() as StructureFile;
        if(!names.includes(key))throw Error(ui("请选择 POSCAR、CONTCAR、XDATCAR 或 OUTCAR。"));
        if(files[key]!==undefined)throw Error(ui("同一次只可选择一个 ")+key+ui(" 文件。"));
        files[key]=await file.text();
        if(controller.signal.aborted)return;
      }
      await run({source:{kind:'files',files}},controller);
    }catch(e){if(!controller.signal.aborted){setError((e as Error).message);setBusy(false);}}
  }
  const sourceName=source?.kind==='job'?source.host+'-'+source.jobId:source?.kind==='folder'?source.path.split('/').filter(Boolean).pop() || 'structure':'vasp';
  return createPortal(<dialog ref={dialog} className="structure-dialog" aria-labelledby="structure-view-title" onCancel={e=>{e.preventDefault();close();}}>
    <header><div><Box size={20}/><h2 id="structure-view-title">{ui("结构与振动")}</h2></div><button type="button" className="icon-button" aria-label={ui("关闭结构窗口")} onClick={close}><X size={19}/></button></header>
    <div className="structure-source-tabs" aria-label={ui("结构数据来源")}>{([['files','本机文件'],['folder','已登记目录'],['job','队列作业']] as const).map(([v,title])=><button type="button" key={v} aria-pressed={v===kind} onClick={()=>{if(v!==kind){reset();setLocalFiles([]);setKind(v);}}}>{title}</button>)}</div>
    <div className="structure-input">
      {kind==='files' && <label>{ui("选择 VASP 文件（可多选）")}<input aria-label={ui("选择 VASP 文件")} type="file" multiple onChange={e=>{reset();setLocalFiles(Array.from(e.target.files ?? []));}}/><small>{ui("可同时选取 POSCAR、CONTCAR、XDATCAR 和 OUTCAR；频率模式来自 OUTCAR。")}</small></label>}
      {kind==='folder' && <label>{ui("计算目录")}<select aria-label={ui("选择结构目录")} value={folderKey} onChange={e=>{reset();setFolderKey(e.target.value);}}>
        {!folders.length && <option value="">{foldersLoaded?ui("暂无已登记目录"):ui("加载中…")}</option>}{folders.map(f=><option key={refKey(f)} value={refKey(f)}>{refLabel(f)}</option>)}</select>
        {foldersError && <small role="alert">{foldersError}</small>}{foldersLoaded && !folders.length && !foldersError && <small>{ui("请先在「文件夹」中读取一个本地或超算计算目录。")}</small>}</label>}
      {kind==='job' && <label>{ui("队列作业")}<select aria-label={ui("选择结构作业")} value={jobKey} onChange={e=>{reset();setJobKey(e.target.value);}}>
        {!job && <option value={jobKey}>{ui("请选择有工作目录的 Slurm 作业")}</option>}{jobs.map(j=><option key={keyForJob(j.source)} value={keyForJob(j.source)}>{clusterLabel(j.source.host)} · {j.source.jobId} · {j.name} · {j.state}</option>)}</select></label>}
      <button type="button" className="button primary" disabled={busy || (kind==='files'?!localFiles.length:kind==='folder'?!folder:!job)} onClick={()=>void read()}>{busy?ui("读取中…"):ui("读取结构")}</button>
    </div>
    {error && <p role="alert" className="notice amber">{error}</p>}
    {data && source && <Preview busy={busy} data={data} sourceName={sourceName} select={selection=>void run({source,...selection})}/>}
  </dialog>,document.body);
}
