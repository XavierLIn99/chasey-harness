import { ui } from './interface-language';
import { useState } from 'react';
import { ArrowDownToLine, GitBranch, Play } from 'lucide-react';
import type { ExecutionPlan, PlanAction, PlanRef, ScriptVersion } from './execution-plans';
import type { ExecutionPlanRun } from '../../task-server/execution-plan-runs';
import type { Task } from './types';
import { TaskChoices, type PlanEdit } from './ExecutionPlansEditor';
import type { ExecutionCatalog } from './ExecutionPlans';

const runLabels:Record<ExecutionPlanRun['status'],string>={
  running:ui("运行中"),succeeded:ui("成功"),failed:ui("失败"),cancelled:ui("已取消"),
};
export function executionUsage(runs:ExecutionPlanRun[],planId:string,version?:number) {
  const done=runs.filter(r=>r.planId===planId && (version===undefined || r.version===version) && r.status==='succeeded');
  return {runs:done.length,tasks:new Set(done.map(r=>r.taskId)).size};
}

interface Props {
  plan: ExecutionPlan; version: ScriptVersion; state: ExecutionCatalog; tasks: Task[]; busy: boolean; initialTaskId?:string;
  select: (ref:PlanRef)=>void; edit:(edit:PlanEdit)=>void;
  mutate:(action:PlanAction)=>Promise<void>; run:(taskId:string,ref:PlanRef,cwd:string|null)=>Promise<void>;
  cancel:(id:string)=>Promise<void>;
}
export function ExecutionPlansDetail({plan,version,state,tasks,busy,initialTaskId,select,edit,mutate,run,cancel}:Props) {
  const ref={planId:plan.id,version:version.version};
  const bindings=state.bindings.filter(b=>b.planId===plan.id);
  const bound=bindings.filter(b=>b.version===version.version && tasks.some(t=>t.id===b.task.id));
  const [selected,setSelected]=useState<string[]>(initialTaskId && tasks.some(t=>t.id===initialTaskId)?[initialTaskId]:[]);
  const [target,setTarget]=useState(initialTaskId ?? ''),[cwd,setCwd]=useState('');
  const selectedTask=bound.find(b=>b.task.id===target) ?? (!initialTaskId && !target && bound.length===1?bound[0]:undefined);
  const runs=state.runs.filter(r=>r.planId===plan.id && r.version===version.version);
  const usage=executionUsage(runs,plan.id);
  const general=state.plans.find(p=>p.scope==='general' && p.parent?.planId===plan.id && p.parent.version===version.version);
  const parent=state.plans.find(p=>p.id===plan.parent?.planId);
  const parentVersion=parent?.versions.find(v=>v.version===plan.parent?.version);
  const latest=plan.versions.at(-1)!;
  const targetBusy=!!selectedTask && runs.some(r=>r.taskId===selectedTask.task.id && r.status==='running');
  const missingDirectory=!!cwd && !state.directories.includes(cwd);
  return <>
    <section className="wf-card">
      <div className="wf-heading"><div><small>{plan.scope==='general'?ui("通用执行方案"):ui("特殊执行方案")}</small>
        <h2>{version.title}</h2></div>
        <label>{ui("脚本版本")}<select value={version.version} onChange={e=>select({planId:plan.id,version:Number(e.target.value)})}>
          {[...plan.versions].reverse().map(v=><option key={v.version} value={v.version}>v{v.version}{v.note?' · '+v.note.slice(0,48):''}</option>)}
        </select></label>
      </div>
      {version.description && <p className="exec-description">{version.description}</p>}
      <p className="wf-muted">v{version.version} {ui("已在")} {usage.tasks} {ui("个任务中成功运行")} {usage.runs} {ui("次。")}</p>
      {version.note && <p><b>{ui("本版改动")}　</b>{version.note}</p>}
      {version.basisTasks.length>0 && <p><b>{ui("改进依据")}　</b>{version.basisTasks.map(t=>t.title).join('、')}</p>}
      {parent && parentVersion && <button className="text-button" onClick={()=>select({planId:parent.id,version:parentVersion.version})}>
        {ui("来源方案")}　{parentVersion.title} · v{parentVersion.version}</button>}
      {plan.source && <p className="wf-muted">{ui("源自经验流程库 v")}{plan.source.version}</p>}
      <details className="exec-script"><summary>{ui("查看固定脚本 ·")} {version.filename}（{version.runner==='python'?'Python':'Bash'}）</summary>
        <pre>{version.script}</pre><div className="wf-toolbar"><a className="button secondary"
          href={'/api/v1/execution-plans/'+encodeURIComponent(plan.id)+'/'+version.version+'/script'} download={version.filename}>
          <ArrowDownToLine size={14}/>{ui("下载此版脚本")}</a><small className="exec-hash">SHA-256　{version.sha256}</small></div>
      </details>
      <div className="wf-toolbar exec-actions">
        {latest.version===version.version && <button className="button secondary" disabled={busy} onClick={()=>edit({mode:'revise',plan,base:version})}>
          <GitBranch size={14}/>{ui("改进此版本")}</button>}
        <button className="button secondary" disabled={busy} onClick={()=>edit({mode:'fork',plan,base:version})}>{ui("派生特殊方案")}</button>
        {plan.scope==='special' && (general?<button className="button secondary" onClick={()=>select({planId:general.id,version:1})}>{ui("查看已收录的通用方案")}</button>
          :<button className="button lavender" disabled={busy} onClick={()=>void mutate({action:'promote',from:ref})}>{ui("将 v")}{version.version} {ui("收入通用库")}</button>)}
      </div>
      {plan.scope==='special' && !general && usage.tasks>=2 && <p className="wf-muted">{ui("这个版本已在多个任务中成功运行，可考虑收入通用库。")}</p>}
    </section>
    <section className="wf-card"><h2>{ui("任务与运行")}</h2>
      <p className="wf-muted">{bound.length?ui("已固定本版的任务　")+bound.map(b=>b.task.title).join('、'):ui("先选择画布上的任务，将它固定到此版脚本。")}</p>
      <details className="exec-assignment" open={(!bound.length || !!initialTaskId && !bound.some(b=>b.task.id===initialTaskId)) || undefined}>
        <summary>{ui("为任务固定 v")}{version.version}</summary>
        <TaskChoices tasks={tasks} label={ui("选择要固定版本的任务")} value={selected} change={setSelected}/>
        {bindings.some(b=>selected.includes(b.task.id) && b.version!==version.version) &&
          <p className="wf-muted">{ui("保存后，所选任务下次将使用 v")}{version.version}{ui("。已有执行记录保留原版本。")}</p>}
        <button className="button secondary" disabled={busy || !selected.length || selected.every(id=>bound.some(b=>b.task.id===id))}
          onClick={()=>void mutate({action:'assign',ref,taskIds:selected})}>{ui("固定到所选任务")}</button>
      </details>
      {bound.length>0 && <div className="exec-launch">
        <div className="wf-row">
          <label className="wf-grow">{ui("执行任务")}<select value={selectedTask?.task.id ?? ''} onChange={e=>setTarget(e.target.value)}>
            <option value="">{ui("选择已固定本版的任务")}</option>
            {bound.map(b=><option key={b.task.id} value={b.task.id}>{tasks.find(t=>t.id===b.task.id)?.title ?? b.task.title}</option>)}
          </select></label>
          <label className="wf-grow">{ui("本机工作目录")}<select value={cwd} onChange={e=>setCwd(e.target.value)}>
            {missingDirectory && <option value={cwd}>{ui("目录已移除 ·")} {cwd}</option>}
            <option value="">{ui("为本次运行新建独立目录")}</option>{state.directories.map(dir=><option key={dir} value={dir}>{dir}</option>)}</select></label>
        </div>
        <p className="wf-muted">{cwd?ui("脚本会以本机用户权限在所选目录运行，可修改其中的文件。"):ui("脚本会在这台电脑的新目录中运行。计算文件所在的本机目录可在「文件夹」中登记。")}
          {' '}{ui("脚本可通过")} <code>CHASEY_TASK_CONTEXT</code> {ui("读取本次任务说明。")}</p>
        <button className="button primary" disabled={busy || targetBusy || !selectedTask || missingDirectory} onClick={()=>selectedTask && void run(selectedTask.task.id,ref,cwd||null)}>
          <Play size={14}/>{targetBusy?ui("本任务正在运行"):ui("运行此版脚本")}</button>
      </div>}
    </section>
    <section className="wf-card"><div className="wf-heading"><h2>v{version.version} {ui("的执行记录")}</h2><small>{runs.length} {ui("次")}</small></div>
      {!runs.length && <p className="wf-muted">{ui("运行后可在这里查看任务、工作目录和脚本输出。")}</p>}
      {runs.map(r=><details key={r.id} className="exec-run">
        <summary>{runLabels[r.status]} · {r.taskTitle} <small>{new Date(r.startedAt).toLocaleString(undefined)}</small></summary>
        <p className="wf-muted">{ui("工作目录")}　<code>{r.cwd}</code></p>
        {r.exitCode!==undefined && <p className="wf-muted">{ui("退出码")}　{r.exitCode}</p>}
        {r.error && <p className="notice amber">{r.error}</p>}
        {r.output && <pre>{r.output}</pre>}
        {r.status==='running' && <button className="button secondary" disabled={busy} onClick={()=>void cancel(r.id)}>{ui("停止这次运行")}</button>}
      </details>)}
    </section>
  </>;
}
