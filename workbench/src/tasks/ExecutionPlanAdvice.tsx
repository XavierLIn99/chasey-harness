import { ui } from './interface-language';
import { useEffect, useRef, useState } from 'react';
import type { WorkflowRequest } from './WorkflowSources';
import type { PlanRef } from './execution-plans';

interface Props {
  request: WorkflowRequest;
  from: PlanRef;
  basisTaskIds: string[];
  onApply: (script: string, note: string) => void;
}
const endpoint = 'v1/execution-plans/advice';

export function ExecutionPlanAdvice({request, from, basisTaskIds, onApply}:Props) {
  const [preview,setPreview] = useState<{content:string;fingerprint:string}>();
  const [suggestion,setSuggestion] = useState<{script:string;note:string}>();
  const [busy,setBusy] = useState(false), [error,setError] = useState('');
  const generation = useRef(0);
  const selection = JSON.stringify([from.planId,from.version,basisTaskIds]);
  useEffect(()=>{
    setPreview(undefined); setSuggestion(undefined); setError(''); setBusy(false);
    return ()=>{ generation.current++; };
  },[selection]);
  async function consult(send:boolean) {
    const current = ++generation.current;
    setBusy(true); setError(''); setSuggestion(undefined);
    const input = {ref:from,taskIds:basisTaskIds};
    try {
      if (send && preview) {
        const result = await request<{script:string;note:string}>(endpoint+'/suggest',{...input,fingerprint:preview.fingerprint});
        if (generation.current === current) setSuggestion(result);
      } else {
        const data = await request<{content:string;fingerprint:string}>(endpoint+'/preview',input);
        if (generation.current === current) setPreview(data);
      }
    } catch (e) { if (generation.current === current) { setError((e as Error).message); setPreview(undefined); } }
    finally { if (generation.current === current) setBusy(false); }
  }
  return <details className="wf-picked"><summary>{ui("根据任务请 Codex 建议改进")}</summary>
    <p className="wf-muted">{ui("选择 1 至 12 个依据任务。你可以先查看将发送的原版脚本、任务笔记和最近一次运行摘要。")}</p>
    <button type="button" className="button secondary" disabled={busy || !basisTaskIds.length || basisTaskIds.length>12} onClick={()=>void consult(false)}>{ui("预览发送内容")}</button>
    {preview && <><pre className="wf-advice-preview">{preview.content}</pre><button type="button" className="button secondary" disabled={busy} onClick={()=>void consult(true)}>{ui("发送给本机 Codex")}</button></>}
    {busy && <p role="status">{ui("正在处理…")}</p>}{error && <p role="alert" className="notice amber">{error}</p>}
    {suggestion && <><h3>{ui("建议版本")}</h3><p>{suggestion.note}</p><pre className="wf-advice-preview">{suggestion.script}</pre>
      <button type="button" className="button secondary" onClick={()=>{onApply(suggestion.script,suggestion.note);setSuggestion(undefined);setPreview(undefined);}}>{ui("用建议替换编辑区脚本")}</button></>}
  </details>;
}
