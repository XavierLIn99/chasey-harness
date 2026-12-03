import { ui } from './interface-language';
import { AssistantConnections, ModelActions } from './AssistantConnections';
import { LocalTools } from './LocalTools';
import { StartupChecklist, type SetupDestination } from './StartupChecklist';
import { LocalAssistantCard, TaskHandoff, useLocalAssistant, type LocalSelection } from './LocalAssistant';
import type { ModelConnection } from './modelServices';
import { ConfigPreview } from './ConfigPreview';
import { TaskPath, TaskSearchResults } from './TaskPath';
import { ProjectTaskClassification, ResearchProject } from './ResearchProject';
import { ProjectResources } from './ProjectResources';
import { NodeStatusWindow } from './NodeStatusWindow';
import { TaskWorkflowPicker } from './CanvasCatalog';
import { TaskTreeActions, type InsertPosition, type MoveTask } from './TaskTreeActions';
import { ProjectTaskTree } from './ProjectTaskTree';
import { TaskRelations } from './TaskRelations';
import { useTaskDrafts, type TaskDraft } from './task-drafts';
import researchCover from '../../docs/assets/chasey-research-cover.png';
import { ClusterPage } from './ClusterPage';
import { WorkflowLibraryPage } from './WorkflowLibraryPage';
import { FolderPage } from './ArcherStorage';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ReactFlow, Background, BackgroundVariant, Controls, Handle, Position, applyNodeChanges, useReactFlow, type Node, type NodeProps, type Edge, MarkerType } from '@xyflow/react';
import { ArrowDownToLine, ArrowUpFromLine, ArrowUpRight, Check, ChevronDown, ChevronRight, Circle, Clock3, FolderOpen, GitBranch, Layers3, Link2, Maximize2, Network, Plus, Search, Settings2, Sparkles, Terminal, Trash2, X, Play, LoaderCircle, CircleCheck, ClipboardList, AlertCircle, PanelRightClose, RefreshCw, LayoutGrid, FileText, Server, Square, ListTree } from 'lucide-react';
import type { Workspace, Task, TaskStatus, Operation, TaskRun, RuntimeStatus, JobRef } from './types';
import { jobRefKey } from './types';
import { ancestors, blockingTasks, effectiveStatus, descendants } from './model';
import { RichText } from '../plugin/RichText';
import release from './release.json';

const versionLabel = <small className="app-version" title={ui("追追版本")}>v{release.version}</small>;

const statusLabels: Record<TaskStatus, string> = { todo: ui("待开始"), running: ui("进行中"), done: ui("已完成"), failed: ui("待处理") };
async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch('/api/' + path, body === undefined ? { headers: { 'X-Chasey-Client': 'task-canvas' } } : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Chasey-Client': 'task-canvas' }, body: JSON.stringify(body) });
  const data = await response.json();
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : data.error?.message || data.message || ui("请求未成功，请重试。"));
  return data as T;
}
const shortDate = (value: string) => new Date(value).toLocaleString(undefined, { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
type TaskNodeData = { task: Task; status: TaskStatus; blocked: boolean; childCount: number; completedChildren: number; active: boolean; dimmed: boolean; onAdd: (id: string) => void; onCollapse: (id: string) => void } & Record<string, unknown>;
type FlowTask = Node<TaskNodeData>;

function TaskCard({ data, selected }: NodeProps<FlowTask>) {
  const { task, status, blocked, childCount, completedChildren, active, dimmed, onAdd, onCollapse } = data;
  return <div className={'task-card ' + (selected ? 'is-selected ' : '') + (dimmed ? 'is-dimmed ' : '') + (task.parentId ? '' : 'is-root')}>
    <Handle type="target" position={Position.Left} title={ui("接收前置依赖")} />
    <div className="card-top"><span className={'card-icon ' + (childCount ? 'group-icon' : '')}>{childCount ? <Layers3 size={15} /> : <FileText size={15} />}</span><span className="card-kind">{childCount ? ui("任务组") : task.parentId ? ui("子任务") : ui("独立任务")}</span><span className={'status-tag ' + (blocked && status !== 'done' ? 'blocked' : status)}>{active && <LoaderCircle size={11} className="spin" />}{blocked && status !== 'done' ? ui("等待依赖") : statusLabels[status]}</span></div>
    <div className="card-title" title={task.title}>{task.title}</div>
    <p className="card-description">{task.description || ui("添加任务目标，让下一步更清晰。")}</p>
    {childCount > 0 && <div className="card-progress"><span style={{ width: (completedChildren / childCount * 100) + '%' }} /></div>}
    <div className="card-bottom"><span>{childCount ? completedChildren + ' / ' + childCount + ui(" 子任务完成") : ui("可继续拆分")}</span><div>
      {childCount > 0 && <button className="icon-button nodrag" title={task.collapsed ? ui("展开子任务") : ui("收起子任务")} onClick={() => onCollapse(task.id)}>{task.collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}</button>}
      <button className="icon-button nodrag" title={ui("为“") + task.title + ui("”添加子任务")} onClick={() => onAdd(task.id)}><Plus size={16} /></button>
    </div></div>
    <Handle type="source" position={Position.Right} title={ui("拖到后续任务，建立依赖")} />
  </div>;
}
const nodeTypes = { task: TaskCard };

function RunFiles({ run }: { run: TaskRun }) {
  const [files, setFiles] = useState<Array<{ path: string; size: number }>>([]);
  useEffect(() => { if (run.directory && run.status !== 'running') void request<{ files: Array<{ path: string; size: number }> }>('runs/' + run.id + '/files').then(data => setFiles(data.files)).catch(() => {}); }, [run.id, run.status, run.directory]);
  const artifacts = files.filter(file => !['events.jsonl', 'stderr.log', 'plan-schema.json', 'task-context.json', 'codex-answer.txt'].includes(file.path));
  return artifacts.length ? <div className="artifact-list"><strong>{ui("本次产物")}</strong>{artifacts.map(file => <a key={file.path} href={'/api/runs/' + encodeURIComponent(run.id) + '/file?path=' + encodeURIComponent(file.path)} download><FileText size={12} /><span>{file.path}</span><ArrowDownToLine size={12} /></a>)}</div> : null;
}

function TaskEditor({ task, classify, onWorkflowApplied, drafts, saveChanges, assistant, connections, workspace, commit, startRun, runtime, busy, onDelete, onAddChild, onClusters, onExecutionPlans, onConfigureAssistant, onSelect }: { task: Task; classify:(op:Operation)=>Promise<void>; onWorkflowApplied: (id: string) => Promise<void>; drafts: ReturnType<typeof useTaskDrafts>; saveChanges: (task: Task, draft: TaskDraft) => Promise<void>; assistant: LocalSelection; connections: ModelConnection[] | null; workspace: Workspace; commit: (op: Operation) => Promise<void>; startRun: (id: string, mode: 'plan' | 'execute') => Promise<void>; runtime: RuntimeStatus | null; busy: boolean; onDelete: () => void; onAddChild: () => void; onClusters: () => void; onExecutionPlans: () => void; onConfigureAssistant: () => void; onSelect: (id: string) => void }) {
  const draft = drafts.forTask(task);
  const title = draft?.title ?? task.title;
  const description = draft?.description ?? task.description;
  const notes = draft?.notes ?? task.notes;
  const [tab, setTab] = useState<'detail' | 'runs'>('detail');
  const children = workspace.tasks.filter(t => t.parentId === task.id);
  const blockers = blockingTasks(workspace, task.id);
  const runs = workspace.runs.filter(run => run.taskId === task.id).slice().reverse();
  const active = runs.some(run => run.status === 'running');
  const dirty = Boolean(draft);
  const canCodex = Boolean(runtime?.codex.available && runtime.codex.loggedIn);
  const status = effectiveStatus(workspace, task.id);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (draft && !busy && !active && title.trim()) await saveChanges(task, draft);
  }
  const saveKey = navigator.platform.toLowerCase().includes('mac') ? '⌘S' : 'Ctrl+S';
  return <>
    <div className="inspector-heading"><h2>{task.title}</h2><span className={'status-tag ' + status}>{statusLabels[status]}</span></div>
    <div className="detail-tabs"><button className={tab === 'detail' ? 'selected' : ''} onClick={() => setTab('detail')}>{ui("任务信息")}</button><button className={tab === 'runs' ? 'selected' : ''} onClick={() => setTab('runs')}>{ui("执行记录")} <small>{runs.length}</small></button></div>
    <div className="inspector-scroll">
      {tab === 'detail' ? <>
        {task.workflowSource && <details className="inspector-section">
          <summary>{ui("流程来源 · Workbench")} {task.workflowSource.version}</summary>
          <code className="wf-package-path">{task.workflowSource.path}</code>
        </details>}
        <ProjectTaskClassification task={task} workspace={workspace} commit={classify}/>
        <TaskRelations task={task} workspace={workspace} commit={commit} onSelect={onSelect} busy={busy || active} />
        <button className="button lavender full" style={{ marginBottom: 18 }} disabled={busy || active || !children.length && (status === 'done' || status === 'running')} onClick={onAddChild}><Plus size={15} />{ui("继续拆分子任务")}</button>
        <TaskWorkflowPicker task={task} request={request} onApplied={onWorkflowApplied} disabled={busy || workspace.runs.some(run => run.status === 'running') || !children.length && (status === 'running' || status === 'done')} />
        <form onSubmit={save} className="task-form" onKeyDown={event => {
          if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.shiftKey ||
              event.metaKey === event.ctrlKey || event.key.toLowerCase() !== 's') return;
          event.preventDefault();
          if (!event.repeat && dirty && !busy && !active) event.currentTarget.requestSubmit();
        }}>
          <label>{ui("任务名称")}<input aria-label={ui("任务名称")} maxLength={200} value={title} readOnly={busy} onChange={e => drafts.change(task, 'title', e.target.value)} required /></label>
          <label>{ui("目标与验收标准")}<textarea aria-label={ui("目标与验收标准")} rows={4} maxLength={10000} value={description} readOnly={busy} onChange={e => drafts.change(task, 'description', e.target.value)} placeholder={ui("这个任务要解决什么？怎样判断完成？")} /></label>
          <label>{ui("状态")}{children.length ? <div className="field-note">{ui("由")} {children.length} {ui("个子任务的状态汇总")}</div> : <select aria-label={ui("任务状态")} value={task.status} disabled={busy || active} onChange={e => void commit({ type: 'updateTask', id: task.id, patch: { status: e.target.value as TaskStatus } })}>{Object.entries(statusLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select>}</label>
          <label>{ui("研究笔记")}<textarea aria-label={ui("研究笔记")} rows={3} value={notes} maxLength={20000} readOnly={busy} onChange={e => drafts.change(task, 'notes', e.target.value)} placeholder={ui("记录判断依据、文件位置或下一步想法…")} /></label>
          {dirty && <small className="field-note" role="status">{!drafts.wasStored(task) ? ui("本机暂存失败，请在关闭窗口前保存修改。") : ui("草稿已暂存，重新打开此任务可以继续编辑。")}</small>}
          <button className="button primary full" disabled={!dirty || busy || active || !title.trim()} type="submit" title={ui("保存此任务的修改（") + saveKey + '）'} aria-keyshortcuts="Meta+S Control+S"><Check size={15} />{dirty ? <>{ui("保存修改")} <kbd>{saveKey}</kbd></> : ui("已保存")}</button>
        </form>
        <button type="button" className="button secondary full" style={{ marginTop: 16 }} disabled={dirty || busy} onClick={onExecutionPlans}><Terminal size={15} />{ui("此任务的执行方案")}</button>
        {!children.length && <button className="button secondary full" disabled={dirty} style={{ marginTop: 16 }} onClick={onClusters}><Server size={15} />{ui("查看此任务的超算匹配")}</button>}
        {assistant.id === 'codex' ? <section className="inspector-section codex-section"><h3><Sparkles size={16} />{ui("与 Codex 协作")}<span className={'tiny-dot ' + (canCodex ? 'connected' : '')} /></h3>
          <p className="muted small">{ui("「协助拆解」会给出子任务建议，由你决定是否采用。「本地执行」会让 Codex 在本机处理这张卡片的任务，并把结果保存到执行记录。")}</p>
          {dirty && <div className="notice">{ui("请先保存修改，再交给 Codex。")}</div>}
          <div className="codex-actions"><button className="button lavender" disabled={!canCodex || active || busy || dirty || children.length > 0} onClick={() => { setTab('runs'); void startRun(task.id, 'plan'); }}><Sparkles size={15} />{ui("协助拆解")}</button><button className="button secondary" disabled={!canCodex || active || busy || dirty || children.length > 0 || blockers.length > 0 || status === 'done'} onClick={() => { setTab('runs'); void startRun(task.id, 'execute'); }}><Play size={14} />{ui("本地执行")}</button></div>
          {children.length > 0 ? <p className="micro">{ui("选择一个末级子任务，再让 Codex 拆解或执行。")}</p> : <p className="micro">{ui("发送本任务、上级目标及前置结果摘要。执行目录独立，不提交超算作业。")}</p>}
          {!canCodex && <div className="notice">{ui("Codex 尚未就绪。请在“本机连接”查看状态。")}</div>}
        </section> : <TaskHandoff onConfigure={onConfigureAssistant} key={assistant.id} assistant={assistant} task={task} workspace={workspace} mcpAvailable={!!connections} dirty={dirty} />}
        <ModelActions taskId={task.id} connections={connections} request={request} disabled={dirty || busy || active}
          canPlan={!children.length && task.status !== 'done' && task.status !== 'running'} onSaved={() => setTab('runs')} />
        <button className="delete-button" disabled={active || busy} onClick={onDelete}><Trash2 size={14} />{ui("删除任务")}{children.length ? ui("及其子任务") : ''}</button>
      </> : <RunList runs={runs} workspace={workspace} commit={commit} onCancel={async id => { await request('runs/' + id + '/cancel', {}); }} />}
    </div>
  </>;
}

function RunList({ runs, workspace, commit, onCancel }: { runs: TaskRun[]; workspace: Workspace; commit: (op: Operation) => Promise<void>; onCancel: (id: string) => Promise<void> }) {
  const [expanded, setExpanded] = useState<string | null>(null), [error, setError] = useState('');
  if (!runs.length) return <div className="empty-state"><Terminal size={28} /><h3>{ui("每次尝试，都留下记录")}</h3><p>{ui("助手提交的拆解建议、写作草稿和本地执行结果会保存在这里。")}</p></div>;
  return <div className="run-list">{error && <div className="notice amber">{error}</div>}{runs.map((run, index) => <article className="run-card" key={run.id}>
    <div className="run-heading"><span className="run-icon">{run.status === 'running' ? <LoaderCircle size={16} className="spin" /> : run.mode === 'plan' ? <Sparkles size={16} /> : <Terminal size={16} />}</span><div><strong>{run.source || 'Codex'} · {run.mode === 'plan' ? ui("任务拆解") : run.mode === 'draft' ? ui("写作草稿") : ui("本地执行")}</strong><small>{shortDate(run.startedAt)}{run.model && ' · ' + run.model}</small></div><span className={'status-tag ' + (run.status === 'succeeded' ? 'done' : run.status === 'running' ? 'running' : 'failed')}>{({ running: '处理中', succeeded: '已返回', failed: '失败', cancelled: '已取消' })[run.status]}</span></div>
    {run.status === 'running' && <><p className="muted small">{ui("Codex 正在处理，可以继续浏览画布。")}</p><button className="button secondary small-button" onClick={() => void onCancel(run.id).catch(e => setError(e.message))}><Square size={12} />{ui("取消这次执行")}</button></>}
    {run.error && <div className="notice amber">{run.error}</div>}
    {run.plan?.length ? <><ol className="plan-list">{run.plan.map(item => <li key={item.id}><strong>{item.title}</strong><p>{item.description}</p>{item.dependsOn.length > 0 && <small>{ui("依赖：")}{item.dependsOn.map(id => run.plan?.find(t => t.id === id)?.title || id).join('、')}</small>}</li>)}</ol><button className="button lavender full" disabled={run.applied || run.status !== 'succeeded'} onClick={() => void commit({ type: 'applyPlan', runId: run.id })}>{run.applied ? <Check size={15} /> : <Plus size={15} />}{run.applied ? ui("已添加到画布") : ui("采用这 ") + run.plan.length + ui(" 个子任务")}</button></> : run.output && <><button className="text-button" onClick={() => setExpanded(expanded === run.id ? 'closed' : run.id)}>{expanded === run.id || expanded === null && index === 0 ? ui("收起结果") : ui("查看结果")}<ChevronDown size={14} /></button>{(expanded === run.id || expanded === null && index === 0) && <div className="run-output"><RichText text={run.output} /></div>}</>}
    {run.mode === 'execute' && run.status === 'succeeded' && <div className="notice">{ui("请检查结果，再手动确认任务完成。程序退出成功不等于计算已收敛。")}</div>}
    <RunFiles run={run} />
    {run.directory && <details className="run-directory"><summary>{ui("本次结果保存位置")}</summary><code>{run.directory}</code></details>}
    <div className="run-task-label">{workspace.tasks.find(t => t.id === run.taskId)?.title || ui("原任务已删除")}</div>
  </article>)}</div>;
}

export function TaskApp() {
  const [connections, setConnections] = useState<ModelConnection[] | null>(null);
  useEffect(() => { void request<ModelConnection[]>('model-connections').then(setConnections).catch(() => {}); }, []);
  const [workspace, setWorkspace] = useState<Workspace | null>(null), [runtime, setRuntime] = useState<RuntimeStatus | null>(null);
  const drafts = useTaskDrafts(workspace?.tasks);
  const searchInput = useRef<HTMLInputElement>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null), [nodes, setNodes] = useState<FlowTask[]>([]);
  const [page, setPage] = useState<'canvas' | 'runs' | 'settings' | 'files' | 'clusters' | 'tracking' | 'workflows'>(location.hash === '#settings' ? 'settings' : location.hash === '#workflows' ? 'workflows' : location.hash === '#tracking' ? 'tracking' : location.hash === '#clusters' ? 'clusters' : (location.hash === '#c1' || location.hash === '#files') ? 'files' : 'canvas');
  const [setupOpenSignal, setSetupOpenSignal] = useState(0);
  const [setupTarget, setSetupTarget] = useState<SetupDestination | null>(null);
  function openSetupDestination(target: SetupDestination) {
    setSetupTarget(target);
    setPage(target === 'clusters' ? 'clusters' : 'settings');
  }
  useEffect(() => {
    if (!setupTarget) return;
    const anchors = { tools: 'local-tools-section', folder: 'project-setup-heading', assistant: 'local-assistant-heading', clusters: 'cluster-setup-heading' };
    const target = document.getElementById(anchors[setupTarget]);
    if (target) {
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    }
    setSetupTarget(null);
  }, [page, setupTarget]);
  const [trackingHost, setTrackingHost] = useState('');
  const [planTaskId, setPlanTaskId] = useState<string>();
  function openLibrary(taskId?: string) { setPlanTaskId(taskId); setPage('workflows'); }
  const [folderTarget,setFolderTarget] = useState<{host:string;path:string}>();
  const [clusterTarget,setClusterTarget] = useState<string>();
  const [returnToProject,setReturnToProject]=useState<{projectId:string;nodeId?:string}>();
  const [trackingProject,setTrackingProject] = useState<string>();
  const [trackingJob,setTrackingJob] = useState<JobRef>();
  function openTracking(host: string, projectId?: string, job?: JobRef, origin?:string, nodeId?:string) {
    setReturnToProject(origin ? {projectId:origin,nodeId} : undefined);
    setTrackingHost(host); setTrackingProject(projectId); setTrackingJob(job); setPage('tracking');
  }
  function openFolder(target?: {host:string;path:string}, origin?:string,nodeId?:string) {setReturnToProject(origin ? {projectId:origin,nodeId} : undefined);setFolderTarget(target);setPage('files');}
  function openCluster(host?:string,origin?:string) {setReturnToProject(origin ? {projectId:origin} : undefined);setClusterTarget(host);setPage('clusters');}
  useEffect(() => {
    if (page === 'settings') history.replaceState(null, '', '#settings');
    else if (page === 'workflows') history.replaceState(null, '', '#workflows');
    else if (page === 'tracking') history.replaceState(null, '', '#tracking');
    else if (page === 'files') history.replaceState(null, '', '#files');
    else if (location.hash === '#settings' || location.hash === '#tracking' || location.hash === '#files' || location.hash === '#c1' || location.hash === '#workflows') history.replaceState(null, '', page === 'clusters' ? '#clusters' : location.pathname + location.search);
  }, [page]);
  const [view, setView] = useState<'status'|'overview'|'resources'|'tree'|'path'|'graph'>('status');
  const [statusNode, setStatusNode] = useState('');
  const [projectChoice,setProjectChoice]=useState(() => {
    try {return sessionStorage.getItem('chasey-active-research-project') ?? '';} catch {return '';}
  });
  const roots=useMemo(()=>workspace?.tasks.filter(t=>!t.parentId) ?? [],[workspace]);
  const project=roots.find(t=>t.id===projectChoice) ?? roots[0];
  const projectId=project?.id;
  const projectIds=useMemo(()=>workspace && projectId ? new Set([projectId,...descendants(workspace,projectId)]) : new Set<string>(),[workspace,projectId]);
  const currentStatusId = projectIds.has(statusNode) ? statusNode : projectId;
  useEffect(()=>{
    if(projectId) try {sessionStorage.setItem('chasey-active-research-project',projectId);} catch { /* Selection stays available in this window. */ }
  },[projectId]);
  const [scopeId, setScopeId] = useState<string | null>(null);
  const [allEdges, setAllEdges] = useState(false);
  const [query, setQuery] = useState(''), [statusFilter, setStatusFilter] = useState('all'), [message, setMessage] = useState(''), [fatal, setFatal] = useState(''), [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<{ id: string; parentId: string | null; relativeTo?: InsertPosition } | null>(null), [deleteId, setDeleteId] = useState<string | null>(null);
  const [newTaskType,setNewTaskType]=useState('');
  const [manageId, setManageId] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState(''), [newDescription, setNewDescription] = useState('');
  const stateRef = useRef(workspace), queue = useRef<Promise<void>>(Promise.resolve()), importing = useRef<HTMLInputElement>(null), dragActive = useRef(false), fitStarted = useRef(false), mutations = useRef(0);
  useEffect(() => {
    if (page !== 'canvas' || modal || deleteId) return;
    function focusSearch(event: KeyboardEvent) {
      if (!searchInput.current || event.defaultPrevented || event.isComposing || event.repeat || event.key !== '/' ||
          event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
          document.querySelector('dialog[open], [aria-modal="true"]:not(dialog), .modal-backdrop') ||
          event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) return;
      event.preventDefault();
      searchInput.current.focus();
    }
    window.addEventListener('keydown', focusSearch);
    return () => window.removeEventListener('keydown', focusSearch);
  }, [page, modal, deleteId]);
  const flow = useReactFlow();
  const accept = useCallback((next: Workspace) => { if (stateRef.current && next.revision < stateRef.current.revision) return; stateRef.current = next; setWorkspace(next); }, []);
  const refresh = useCallback(async () => { const data = await request<Workspace>('workspace'); accept(data); }, [accept]);
  const refreshCodex = useCallback(async () => { setRuntime(await request<RuntimeStatus>('runtime')); }, []);
  const assistant = useLocalAssistant(refreshCodex, request);
  const assistantReady = assistant.id === 'codex' ? !!runtime?.codex.loggedIn : assistant.state === 'installed';
  const assistantStatus = assistant.error ? ui("暂时无法确认") : !assistant.ready ? ui("正在读取") :
    assistant.id === 'none' ? ui("可在本机连接中选择") : assistant.id === 'custom' ? ui("手动交接") :
    assistant.state === 'checking' ? ui("检查中") : assistant.id === 'codex'
    ? (assistantReady ? ui("已登录") : ui("未连接")) : assistantReady ? ui("已安装") : assistant.state === 'missing' ? ui("未检测到") : ui("待检查");
  useEffect(() => { void refresh().catch(e => setFatal(e.message)); }, [refresh]);
  useEffect(() => { const timer = setInterval(() => { if (!mutations.current && !dragActive.current) void refresh().catch(() => setMessage(ui("连接中断，当前画布仍可查看。请确认本地服务正在运行。"))); }, 2500); return () => clearInterval(timer); }, [refresh]);
  useEffect(() => { if (!message) return; const timer = setTimeout(() => setMessage(''), 6500); return () => clearTimeout(timer); }, [message]);
  const saveOperation = useCallback((operation: Operation) => {
    mutations.current++; setBusy(true);
    const action = queue.current.then(async () => {
      try {
        if (!stateRef.current) throw new Error(ui("工作空间尚未载入。"));
        accept(await request<Workspace>('mutate', { expectedRevision: stateRef.current.revision, operation }));
      }
      catch (error) { setMessage((error as Error).message); await refresh().catch(() => {}); throw error; }
      finally { mutations.current--; setBusy(mutations.current > 0); }
    });
    // UI actions are serialized; one failed save must not block later edits.
    queue.current = action.catch(() => {});
    return action;
  }, [accept, refresh]);
  const commit = useCallback((operation: Operation) => saveOperation(operation).catch(() => {}), [saveOperation]);
  async function saveTaskDraft(task: Task, draft: TaskDraft) {
    try {
      await saveOperation({ type: 'updateTask', id: task.id, patch: draft });
      drafts.saved(task, draft);
    } catch { /* saveOperation reports the error; retain the draft for retry. */ }
  }
  const linkJob = async (op: Extract<Operation, { type: 'linkJob' }>) => {
    await commit(op);
    const link = stateRef.current?.jobLinks?.find(item => jobRefKey(item) === jobRefKey(op));
    return (link?.taskId ?? null) === op.taskId;
  };
  const openCreate = useCallback((parentId: string | null, relativeTo?: InsertPosition) => {
    setManageId(null);
    const sibling=relativeTo && stateRef.current?.tasks.find(task=>task.id===relativeTo.siblingId);
    setNewTaskType(sibling?.projectTypeId ?? '');
    setModal({id:crypto.randomUUID(),parentId,relativeTo});
    setNewTitle(''); setNewDescription('');
  }, []);
  const addChild = useCallback((id: string) => openCreate(id), [openCreate]);
  const [revealedGroups, setRevealedGroups] = useState<Set<string>>(() => new Set());
  const collapse = useCallback((id: string) => {
    const task = stateRef.current?.tasks.find(t => t.id === id);
    if (!task) return;
    if (revealedGroups.has(id)) {
      setRevealedGroups(groups => { const next = new Set(groups); next.delete(id); return next; });
      if (task.collapsed) return;
    }
    void commit({ type: 'updateTask', id, patch: { collapsed: !task.collapsed } });
  }, [commit, revealedGroups]);
  const visible = useMemo(() => {
    if (!workspace) return [];
    const hidden = new Set<string>();
    for (const task of workspace.tasks) if (task.collapsed && !revealedGroups.has(task.id)) {
      for (const id of descendants(workspace, task.id)) hidden.add(id);
    }
    return workspace.tasks.filter(task => projectIds.has(task.id) && !hidden.has(task.id)).map(task =>
      task.collapsed && revealedGroups.has(task.id) ? { ...task, collapsed: false } : task);
  }, [workspace, projectIds, revealedGroups]);
  useEffect(() => {
    if (!workspace || view !== 'graph' || dragActive.current) return;
    setNodes(previous => visible.map(task => {
      const status = effectiveStatus(workspace, task.id), children = workspace.tasks.filter(t => t.parentId === task.id);
      const match = (!query || (task.title + ' ' + task.description + ' ' + task.notes).toLowerCase().includes(query.toLowerCase())) && (statusFilter === 'all' || statusFilter === status || statusFilter === 'blocked' && blockingTasks(workspace, task.id).length > 0);
      return { id: task.id, type: 'task', position: task.position, selected: selectedId === task.id, measured: previous.find(n => n.id === task.id)?.measured, data: { task, status, blocked: blockingTasks(workspace, task.id).length > 0, childCount: children.length, completedChildren: children.filter(t => effectiveStatus(workspace, t.id) === 'done').length, active: workspace.runs.some(r => r.taskId === task.id && r.status === 'running'), dimmed: !match, onAdd: addChild, onCollapse: collapse } };
    }));
  }, [workspace, view, visible, selectedId, query, statusFilter, addChild, collapse]);
  const edges = useMemo<Edge[]>(() => {
    if (!workspace) return [];
    const ids = new Set(visible.map(t => t.id));
    const hierarchy: Edge[] = visible.filter(t => t.parentId && ids.has(t.parentId)).map(t => ({ id: 'hierarchy-' + t.id, source: t.parentId!, target: t.id, type: 'smoothstep', selectable: false, style: { stroke: '#b4bdc9', strokeWidth: 1.3, strokeDasharray: '5 5' } }));
    const dependencies: Edge[] = workspace.dependencies.filter(d => ids.has(d.source) && ids.has(d.target) && (allEdges || d.target === selectedId || d.source === selectedId)).map(d => ({ ...d, type: 'smoothstep', animated: workspace.runs.some(r => r.taskId === d.source && r.status === 'running'), markerEnd: { type: MarkerType.ArrowClosed, color: '#8172cd', width: 14, height: 14 }, style: { stroke: '#8172cd', strokeWidth: 1.8 } }));
    return [...hierarchy, ...dependencies];
  }, [workspace, visible, allEdges, selectedId]);
  const fit = useCallback(() => { void flow.fitView({ padding: 0.16, duration: 350, maxZoom: 1 }); }, [flow]);
  const focusTask = useCallback((id: string) => { const t = stateRef.current?.tasks.find(t => t.id === id); if (t) void flow.setCenter(t.position.x + 129, t.position.y + 90, { zoom: window.innerWidth < 800 ? 0.85 : 1, duration: 300 }); }, [flow]);
  async function startRun(taskId: string, mode: 'plan' | 'execute') {
    setBusy(true);
    try { const result = await request<{ runId: string; workspace: Workspace }>('codex', { taskId, mode }); accept(result.workspace); setMessage(mode === 'plan' ? ui("Codex 已开始拆解，建议会出现在执行记录中。") : ui("Codex 已开始本地执行，结果将单独保存。")); }
    catch (e) { setMessage((e as Error).message); } finally { setBusy(false); }
  }
  async function createTask(e: FormEvent) {
    e.preventDefault();
    if (!newTitle.trim() || !modal || busy) return;
    try {
      const values={id:modal.id,title:newTitle.trim(),description:newDescription,relativeTo:modal.relativeTo};
      if (modal.parentId && roots.some(t=>t.id===modal.parentId)) {
        const type=workspace?.projectTaskTypes?.find(t=>t.id===newTaskType && t.projectId===modal.parentId);
        await saveOperation({type:'createProjectTask',...values,projectId:modal.parentId,typeId:newTaskType || null,expectedWorkflow:type?.workflow ?? null});
      } else await saveOperation({type:'addTask',...values,parentId:modal.parentId});
      setModal(null);
      if (!modal.parentId) openProject(modal.id); else select(modal.id);
    } catch { /* The dialog remains available for corrections or retry. */ }
  }
  async function moveInTree(operation: MoveTask) {
    await saveOperation(operation);
    select(operation.id);
  }
  async function deleteBranch(id: string) {
    try {
      await saveOperation({type:'deleteTask',id});
      setDeleteId(null);
      if (!stateRef.current?.tasks.some(task => task.id === selectedId)) setSelectedId(null);
    } catch { /* The error is visible; keep the confirmation open. */ }
  }
  function select(id: string) {
    const current = stateRef.current;
    const task = current?.tasks.find(t => t.id === id); if (!task || !current) return;
    const lineage = ancestors(current, id);
    const path = new Set(lineage);
    const collapsed = current.tasks.filter(t => t.collapsed && path.has(t.id));
    if (collapsed.length) setRevealedGroups(groups => new Set([...groups, ...collapsed.map(t => t.id)]));
    setQuery(''); setStatusFilter('all');
    setProjectChoice(lineage.at(-1) ?? id);
    if (view === 'status') setStatusNode(id);
    setSelectedId(id); setScopeId(task.parentId ?? id); setPage('canvas');
    if (view === 'graph') setTimeout(() => focusTask(id), 100);
  }
  function openScope(id: string) {
    const current=stateRef.current;
    if(current) setProjectChoice(ancestors(current,id).at(-1) ?? id);
    setScopeId(id); setSelectedId(null); setQuery(''); setStatusFilter('all');
  }
  function openStatus(id:string) {
    openScope(id);
    setStatusNode(id);
    setView('status');
    setPage('canvas');
  }
  function openProject(id:string) {openStatus(id);}
  function returnToOrigin() {
    if (!returnToProject) return;
    const {projectId, nodeId} = returnToProject;
    if (nodeId) openStatus(stateRef.current?.tasks.some(t => t.id === nodeId) ? nodeId : projectId);
    else {openProject(projectId);setView('resources');}
    setReturnToProject(undefined);
  }
  function switchView(next:typeof view) {setView(next);setQuery('');setStatusFilter('all');setSelectedId(null);}
  function locateTask(id:string) {
    if (view==='overview') setView('tree');
    select(id);
  }
  async function showAppliedWorkflow(id: string) {
    await refresh();
    setView('tree');
    select(id);
  }
  function addProject() {
    openCreate(null);
  }
  async function createWorkflowPlan(operation: Extract<Operation, {type: 'addWorkflowPlan'}>) {
    await saveOperation(operation);
    openScope(operation.rootId);
    setView('path');
    setPage('canvas');
    setMessage(ui("已在画布创建「") + operation.title + ui("」，共 ") + operation.steps.length + ui(" 个待办步骤。"));
  }
  async function arrange() {
    if (!workspace) return;
    const positions: Array<{ id: string; x: number; y: number }> = []; let row = 0;
    function visit(task: Task, depth: number) { const start = row; const children = workspace!.tasks.filter(t => t.parentId === task.id); if (!children.length) { positions.push({ id: task.id, x: depth * 350, y: row++ * 210 }); } else { children.forEach(t => visit(t, depth + 1)); positions.push({ id: task.id, x: depth * 350, y: (start + row - 1) * 105 }); } }
    if (!project) return;
    visit(project,0);
    await commit({ type: 'layout', positions }); setTimeout(fit, 100);
  }
  async function importWorkspace(file: File | undefined) {
    if (!file) return;
    try { if (file.size > 2 * 1024 * 1024) throw new Error(ui("任务备份超过 2 MB，请使用较小的文件。")); const incoming = JSON.parse(await file.text()); if (!window.confirm(ui("导入将替换当前任务画布。服务器会保留替换前的备份。继续吗？"))) return; accept(await request<Workspace>('import', { workspace: incoming })); setSelectedId(null); setMessage(ui("已恢复任务数据。执行目录中的原始文件不包含在这份备份内。")); setTimeout(fit, 100); } catch (e) { setMessage((e as Error).message); } finally { if (importing.current) importing.current.value = ''; }
  }
  if (fatal) return <div className="loading-screen"><AlertCircle size={30} /><h2>{ui("暂时无法连接本地服务")}</h2>{versionLabel}<p>{fatal}</p><button className="button primary" onClick={() => { setFatal(''); void refresh().catch(e => setFatal(e.message)); }}>{ui("重新连接")}</button></div>;
  if (!workspace) return <div className="loading-screen"><LoaderCircle size={28} className="spin" /><p>{ui("正在打开你的任务画布…")}</p>{versionLabel}</div>;
  const managing = workspace.tasks.find(task => task.id === manageId);
  const deleting = workspace.tasks.find(task => task.id === deleteId);
  const anchor = modal?.relativeTo && workspace.tasks.find(task => task.id === modal.relativeTo?.siblingId);
  const selected = workspace.tasks.find(t => t.id === selectedId && projectIds.has(t.id));
  const leafTasks = workspace.tasks.filter(t => !workspace.tasks.some(child => child.parentId === t.id));
  const running = workspace.runs.filter(r => r.status === 'running').length;
  return <div className="task-app">
    <aside className="sidebar"><div className="brand"><span className="brand-symbol"><Network size={23} /></span><div><strong>{ui("追追")}<span> Research</span></strong><small>{ui("把想法，变成下一步。")}</small></div></div>
      <div className="workspace-picker"><span className="workspace-avatar">{ui("研")}</span><div><button className="workspace-title" title={ui("修改工作空间名称")} onClick={()=>{const name=window.prompt(ui("工作空间名称"),workspace.name);if(name?.trim()) void commit({type:'renameWorkspace',name:name.trim()});}}><strong>{workspace.name}</strong></button><small>{ui("本地工作空间")}</small></div><ChevronDown size={14} /></div>
      <nav className="main-nav"><button title={ui("文件夹")} className={page === 'files' ? 'active' : ''} onClick={() => openFolder()}><FolderOpen size={17} />{ui("文件夹")}</button><button title={ui("课题管理")} className={page === 'canvas' ? 'active' : ''} onClick={() => {setPage('canvas');switchView('status');}}><Network size={17} />{ui("课题管理")}<span>{roots.length}</span></button><button title={ui("超算资源")} className={page === 'clusters' ? 'active' : ''} onClick={() => openCluster()}><Server size={17} />{ui("超算资源")}</button><button title={ui("任务追踪")} className={page === 'tracking' ? 'active' : ''} onClick={() => openTracking('')}><ListTree size={17} />{ui("任务追踪")}</button><button title={ui("经验流程库")} className={page==='workflows'?'active':''} onClick={()=>openLibrary()}><Layers3 size={17}/>{ui("经验流程库")}</button><button className={page === 'runs' ? 'active' : ''} onClick={() => setPage('runs')}><Clock3 size={17} />{ui("执行记录")}{running > 0 && <span className="active-count">{running}</span>}</button><button className={page === 'settings' ? 'active' : ''} onClick={() => setPage('settings')}><Settings2 size={17} />{ui("本机连接")}</button></nav>
      <div className="sidebar-section-title"><span>{ui("我的课题")}</span><button className="icon-button" title={ui("新建课题")} onClick={addProject}><Plus size={15}/></button></div>
      <div className="outline">{roots.length ? roots.map(task => <button key={task.id} className={'outline-row topic-project-button'+(page==='canvas' && projectId===task.id?' selected':'')} onClick={()=>openProject(task.id)}><FolderOpen size={13}/><span>{task.title}</span></button>) : <p className="muted small sidebar-empty">{ui("还没有课题。")}</p>}</div>
      <div className="sidebar-bottom"><div className="sidebar-codex"><span className={'tiny-dot ' + (assistantReady ? 'connected' : '')} /><strong>{assistant.name}</strong><span>{assistantStatus}</span><ArrowUpRight size={13} onClick={() => setPage('settings')} /></div><div className="local-label"><span className="local-avatar">L</span><div>{ui("本地开发版")}<small>{ui("数据保存在这台电脑")}</small></div></div></div>
    </aside>
    <main className="main-area"><header className="topbar"><div className="breadcrumb">{returnToProject && roots.some(t=>t.id===returnToProject.projectId) && ['files','clusters','tracking'].includes(page) ?
        <button className="text-button" onClick={returnToOrigin}>{returnToProject.nodeId ? ui("返回工作状态") : ui("返回课题资源")}</button> : <span>{ui("我的研究空间")}</span>}<ChevronRight size={12} /><strong>{page === 'canvas' ? ui("课题管理") : page === 'runs' ? ui("执行记录") : page === 'files' ? ui("文件夹") : page === 'clusters' ? ui("超算资源") : page === 'tracking' ? ui("任务追踪") : page === 'workflows' ? ui("经验流程库") : ui("本机连接")}</strong></div><div className="topbar-actions">
      <button type="button" className="setup-shortcut" title={ui("打开基础配置检查单")} aria-label={ui("打开基础配置检查单")} aria-haspopup="dialog"
        onClick={() => setSetupOpenSignal(signal => signal + 1)}>
        <ClipboardList size={16} aria-hidden="true" /><span>{ui("配置检查单")}</span>
      </button>{versionLabel}<span className="save-state" role="status">{busy ? <LoaderCircle size={13} className="spin" /> : drafts.count ? <FileText size={13} /> : <Check size={13} />}{busy ? ui("保存中") : drafts.count ? drafts.count + ui(" 个任务有未提交草稿") : ui("已保存到本机")}</span><a className="icon-button" href="/api/export" download title={ui("导出任务备份")}><ArrowDownToLine size={17} /></a><button className="icon-button" title={ui("导入任务备份")} onClick={() => importing.current?.click()}><ArrowUpFromLine size={17} /></button><input ref={importing} type="file" accept=".json,application/json" hidden onChange={e => void importWorkspace(e.target.files?.[0])} /></div></header>
      {page === 'canvas' ? <><section className="page-heading canvas-heading topic-header">
        <a className="canvas-cover" href={researchCover} target="_blank" rel="noopener noreferrer" aria-label={ui("查看追追 Research 封面原图")}><img src={researchCover} alt={ui("追追 Research，铜原子表面上方的紫色反应路径")}/></a>
        <div className="canvas-heading-title"><label className="topic-picker">{ui("当前课题")}{project && <select aria-label={ui("切换课题")} value={project.id} onChange={e=>openProject(e.target.value)}>{roots.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}</select>}</label>
        <h1>{project ? <button className="workspace-title" title={ui("查看课题信息")} onClick={()=>select(project.id)}>{project.title}</button> : ui("我的课题")}</h1>{view !== 'status' && project?.description && <p className="topic-description">{project.description}</p>}</div>
        <button className="button secondary new-task-button" onClick={addProject}><Plus size={16}/>{ui("新建课题")}</button></section>
        {project ? <>
        <nav className="canvas-layer-tabs topic-nav" aria-label={ui("课题视图")}>
          <button aria-pressed={view==='status'} onClick={()=>switchView('status')}><LayoutGrid size={15}/>{ui("工作状态")}</button>
          <button aria-pressed={view==='overview'} onClick={()=>switchView('overview')}><ClipboardList size={15}/>{ui("任务编排")}</button>
          <button aria-pressed={view==='resources'} onClick={()=>switchView('resources')}><Server size={15}/>{ui("资源与监测")}</button>
          <button aria-pressed={view==='tree'} onClick={()=>switchView('tree')}><ListTree size={15}/>{ui("任务树")}</button>
          <button aria-pressed={view==='path'} onClick={()=>switchView('path')}><GitBranch size={15}/>{ui("任务路径")}</button>
          <button aria-pressed={view==='graph'} onClick={()=>switchView('graph')}><Network size={15}/>{ui("自由画布")}</button>
        </nav>
        {view !== 'resources' && <div className="canvas-toolbar path-toolbar"><div className="search-field"><Search size={15} /><input ref={searchInput} aria-label={ui("搜索任务")} aria-keyshortcuts="/" title={ui("按 / 搜索任务")} placeholder={ui("搜索所有课题的任务…")} value={query} onChange={e => setQuery(e.target.value)} />{!query && <kbd aria-hidden="true">/</kbd>}{query && <button className="icon-button" title={ui("清除搜索")} onClick={() => setQuery('')}><X size={12} /></button>}</div><select aria-label={ui("按状态筛选")} value={statusFilter} onChange={e => setStatusFilter(e.target.value)}><option value="all">{ui("全部状态")}</option><option value="todo">{ui("待开始")}</option><option value="running">{ui("进行中")}</option><option value="done">{ui("已完成")}</option><option value="blocked">{ui("等待依赖")}</option><option value="failed">{ui("待处理")}</option></select><div className="toolbar-spacer" />{view === 'graph' && <><label className="edge-toggle"><input type="checkbox" checked={allEdges} onChange={e => setAllEdges(e.target.checked)} />{ui("全部依赖线")}</label><button className="toolbar-button" title={ui("整理布局")} onClick={() => void arrange()}><LayoutGrid size={15} />{ui("整理布局")}</button><button className="toolbar-button" title={ui("适合画布")} onClick={fit}><Maximize2 size={15} />{ui("适合画布")}</button></>}</div>}
        {view === 'graph' && <div className="mobile-task-picker"><ListTree size={14} /><select aria-label={ui("定位任务")} value={selectedId || ''} onChange={e => { if (e.target.value) select(e.target.value); }}><option value="">{ui("选择一个任务查看详情…")}</option>{workspace.tasks.filter(t=>projectIds.has(t.id)).map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</select></div>}<div className="canvas-and-detail">{view==='resources' ?
          <div className="topic-resource-scroll"><div className="topic-resource-inner"><ProjectResources key={project.id} project={project} workspace={workspace} request={request} commit={saveOperation} onFolder={ref=>openFolder(ref,project.id)} onCluster={host=>openCluster(host,project.id)} onTracking={(host,id,job)=>openTracking(host,id,job,project.id)}/></div></div>
          : view==='status' ? (query.trim() || statusFilter !== 'all'
            ? <div className="path-board"><TaskSearchResults workspace={workspace} query={query} filter={statusFilter} onLocate={openStatus}/></div>
            : <NodeStatusWindow key={project.id} workspace={workspace} projectId={project.id} nodeId={currentStatusId ?? project.id} request={request}
                onNavigate={openStatus} onEdit={select} onAddChild={addChild} onResources={()=>switchView('resources')}
                onFolder={ref=>openFolder(ref,project.id,currentStatusId)} onTracking={(host,id,job)=>openTracking(host,id,job,project.id,currentStatusId)}/>)
          : view==='overview' && !query.trim() ? <ResearchProject key={project.id} project={project} workspace={workspace} request={request} commit={saveOperation} selectedId={selected?.id ?? null} onSelect={select} onManage={setManageId} onLibrary={()=>openLibrary()} onResources={()=>switchView('resources')} projectIds={projectIds} filter={statusFilter}/>
          : view==='tree' || view==='overview' ? (query.trim()
          ? <div className="path-board"><TaskSearchResults workspace={workspace} query={query} filter={statusFilter} onLocate={locateTask}/></div>
          : <ProjectTaskTree projectId={project.id} workspace={workspace} selectedId={selectedId} filter={statusFilter} onSelect={openStatus} onAddChild={addChild} onAddProject={addProject} onManage={setManageId}/>)
          : view === 'path' ? <TaskPath projectId={project.id} workspace={workspace} scopeId={scopeId && projectIds.has(scopeId)?scopeId:project.id} selectedId={selectedId} query={query} filter={statusFilter} onScope={openScope} onSelect={select} onLocate={locateTask} onAddRoot={addProject} /> : <div className="canvas-container">
          {!workspace.tasks.length && <div className="canvas-empty"><Network size={35} /><h2>{ui("从一个值得探索的问题开始")}</h2><p>{ui("创建任务，再把它拆成可以逐步完成的小任务。")}</p><button className="button primary" onClick={addProject}><Plus size={16} />{ui("创建第一个任务")}</button></div>}
          <ReactFlow key={project.id} nodes={nodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={changes => setNodes(current => applyNodeChanges(changes, current))} onNodeClick={(_, node) => { setSelectedId(node.id); setScopeId(node.data.task.parentId ?? node.id); }} onPaneClick={() => setSelectedId(null)} onNodeDragStart={() => { dragActive.current = true; }} onNodeDragStop={(_, node) => { dragActive.current = false; void commit({ type: 'updateTask', id: node.id, patch: { position: node.position } }); }} onConnect={connection => { if (connection.source && connection.target) { setSelectedId(connection.target); void commit({ type: 'addDependency', source: connection.source, target: connection.target }); } }} onEdgeClick={(_, edge) => { if (!edge.id.startsWith('hierarchy-')) { setSelectedId(edge.target); setMessage(ui("已打开后续任务，可在“前置依赖”中移除这条连线。")); } }} onInit={() => { if (selectedId) { focusTask(selectedId); return; } if (!fitStarted.current) { fitStarted.current = true; setTimeout(() => { const first = project; if (first) { if (window.innerWidth < 800) focusTask(first.id); else void flow.setCenter(first.position.x + 380, first.position.y + 30, { zoom: 0.85, duration: 200 }); } }, 180); } }} nodeDragThreshold={0} fitView={!selectedId} fitViewOptions={{ padding: 0.16, maxZoom: 1 }} minZoom={0.15} maxZoom={1.8} deleteKeyCode={null} proOptions={{ hideAttribution: false }}>
            <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="#cfd5e0" /><Controls showInteractive={false} position="bottom-left" />
          </ReactFlow>
          {query.trim() && <TaskSearchResults workspace={workspace} query={query} filter={statusFilter} onLocate={locateTask}/>}
          <div className="canvas-legend"><span><i className="hierarchy-line" />{ui("子任务")}</span><span><i className="dependency-line" />{ui("前置依赖")}</span></div><div className="canvas-tip">{ui("从前置任务右侧圆点，连到后续任务左侧圆点")}</div>
        </div>}{selected && view!=='resources' ? <aside className="inspector"><button className="inspector-close icon-button" title={ui("关闭任务详情")} onClick={() => setSelectedId(null)}><PanelRightClose size={17} /></button><TaskEditor classify={saveOperation} onWorkflowApplied={showAppliedWorkflow} drafts={drafts} saveChanges={saveTaskDraft} onConfigureAssistant={() => openSetupDestination('assistant')} assistant={assistant} connections={connections} key={selected.id} task={selected} workspace={workspace} commit={commit} startRun={startRun} runtime={runtime} busy={busy} onDelete={() => setDeleteId(selected.id)} onAddChild={() => addChild(selected.id)} onSelect={select} onExecutionPlans={() => openLibrary(selected.id)} onClusters={() => openCluster()} /></aside> : null}</div>
        </> : <section className="topic-board"><h2>{ui("还没有课题")}</h2><p>{ui("新建课题后，可以选择工作流、添加具体任务和关联资源。")}</p></section>}
      </> : page === 'workflows' ? <WorkflowLibraryPage canUseCodex={assistant.id === 'codex'} key={planTaskId ?? 'library'} initialTaskId={planTaskId} request={request} tasks={workspace.tasks} onCreatePlan={createWorkflowPlan}/> : (page === 'clusters' || page === 'tracking') ? <ClusterPage focusHost={clusterTarget} trackingProject={trackingProject} trackingJob={trackingJob} refreshWorkspace={refresh} workspace={workspace} linkJob={linkJob} onTrack={openTracking} trackingHost={page === 'tracking' ? trackingHost : undefined} request={request} tasks={leafTasks} selectedId={selectedId} onSelect={setSelectedId} busy={busy || running > 0} onNeed={(id, computeNeed) => void commit({ type: 'updateTask', id, patch: { computeNeed } })} /> : page === 'files' ? <FolderPage initialFolder={folderTarget} assistant={assistant} request={request} onHosts={() => openCluster()} /> : page === 'runs' ? <div className="full-page"><div className="eyebrow">EVERY ATTEMPT COUNTS</div><h1>{ui("执行记录")}</h1><p className="muted">{ui("保留每次拆解和执行的结果。采用建议、确认完成，都由你决定。")}</p><RunList runs={workspace.runs.slice().reverse()} workspace={workspace} commit={commit} onCancel={async id => { await request('runs/' + id + '/cancel', {}); await refresh(); }} /></div> : <div className="full-page settings-page"><div className="eyebrow">YOUR LOCAL WORKSPACE</div>
        <h1>{ui("本机连接")}</h1><p className="muted">{ui("画布独立运行，按需调用你已有的工具。")}</p><LocalAssistantCard assistant={assistant} runtime={runtime} /><LocalTools request={request} assistant={assistant.id} assistantName={assistant.name} onConfigureAssistant={() => openSetupDestination('assistant')} /><AssistantConnections key={connections ? "ready" : "waiting"} connections={connections} update={setConnections} request={request} /><ConfigPreview /><button className="button secondary" onClick={() => openCluster()}><Server size={15} />{ui("查看超算资源")}</button><section className="connection-card"><div className="connection-icon"><FolderOpen size={24} /></div><div><h2>{ui("本地数据")}</h2><p>{ui("任务和执行记录保存在本机。导出 JSON 可备份任务数据；结果文件需另外备份。")}</p><code>{runtime?.storagePath || '.task-data/workspace.json'}</code><div className="settings-actions"><a className="button secondary" href="/api/export" download><ArrowDownToLine size={14} />{ui("导出任务备份")}</a></div></div></section></div>}
    </main>
    <StartupChecklist request={request} workspaceReady={!!workspace} manualOpenSignal={setupOpenSignal} onNavigate={openSetupDestination}
      assistantStatus={assistant.name + ' · ' + assistantStatus} />
    {message && <div role="status" className="toast"><AlertCircle size={16} /><span>{message}</span><button className="icon-button" title={ui("关闭提示")} onClick={() => setMessage('')}><X size={14} /></button></div>}
    {managing && <TaskTreeActions key={managing.id} workspace={workspace} task={managing} busy={busy} onMove={moveInTree}
      onClose={() => setManageId(null)} onInsert={(task, side) => openCreate(task.parentId,{siblingId:task.id,side})}
      onDelete={id => {setManageId(null);setDeleteId(id);}}/>}
    {modal && <div className="modal-backdrop" onClick={e => { if (e.target === e.currentTarget) setModal(null); }}><form className="modal" onSubmit={createTask}><div className="modal-heading"><span className="modal-icon"><GitBranch size={22} /></span><button type="button" className="icon-button" title={ui("关闭新建任务")} onClick={() => setModal(null)}><X size={18} /></button></div><h2>{anchor ? (modal.parentId ? ui("插入同级任务") : ui("插入项目")) : modal.parentId ? ui("添加子任务") : ui("新建课题")}</h2><p>{anchor ? ui("位置在「") + anchor.title + '」' + (modal.relativeTo?.side === 'before' ? ui("上方") : ui("下方")) + ui("。执行先后由前置依赖决定。") : modal.parentId ? ui("上级任务：") + workspace.tasks.find(t => t.id === modal.parentId)?.title : ui("为这次研究设定目标，再按类型添加具体任务。")}</p>{modal.parentId && roots.some(t=>t.id===modal.parentId) && <label>{ui("课题任务类型")}<select value={newTaskType} onChange={e=>setNewTaskType(e.target.value)}>
      <option value="">{ui("未分类")}</option>{(workspace.projectTaskTypes ?? []).filter(type=>type.projectId===modal.parentId).map(type=><option key={type.id} value={type.id}>{type.name}{type.workflow?' · '+type.workflow.title+' v'+type.workflow.version:''}</option>)}</select></label>}<label>{modal.parentId ? ui("任务名称") : ui("课题名称")}<input autoFocus aria-label={ui("新任务名称")} required maxLength={200} placeholder={ui("例如：检查初态结构的收敛情况")} value={newTitle} onChange={e => setNewTitle(e.target.value)} /></label><label>{ui("目标与验收标准")}<textarea aria-label={ui("新任务目标")} rows={4} maxLength={10000} placeholder={ui("描述需要完成的工作，以及预期产物…")} value={newDescription} onChange={e => setNewDescription(e.target.value)} /></label><div className="modal-footer"><button type="button" className="button secondary" onClick={() => setModal(null)}>{ui("取消")}</button><button className="button primary" disabled={!newTitle.trim() || busy}><Plus size={16} />{modal.parentId ? ui("创建子任务") : ui("创建课题")}</button></div></form></div>}
    {deleting && <div className="modal-backdrop"><div className="modal"><h2>{ui("删除这个任务？")}</h2><p>{ui("将移除“")}{deleting.title}”{descendants(workspace, deleting.id).length ? ui("及其 ") + descendants(workspace, deleting.id).length + ui(" 个子任务") : ''}{ui("、关联连线和画布中的执行记录。磁盘结果文件会保留。建议先导出任务备份。")}</p><div className="modal-footer"><button className="button secondary" onClick={() => setDeleteId(null)}>{ui("保留")}</button><button className="button danger" disabled={busy} onClick={() => void deleteBranch(deleting.id)}>{ui("删除任务")}</button></div></div></div>}
  </div>;
}
