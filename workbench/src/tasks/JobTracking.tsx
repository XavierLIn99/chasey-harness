import { ui } from './interface-language';
import { JobMonitorEditor, TrackingTypes, type TrackingSave } from './TrackingEditor';
import { metricLabels as metrics, fileReadings, rawProfiles, profiles, trackingJobs, type JobMonitor, type TrackingProfile } from './tracking';
import { StructureViewer } from './StructureViewer';
import type { StructureSource } from './structure-types';
import { TrackingCheckDialog, type CheckDraft, type CheckSelection } from './TrackingCheckDialog';
import { Fragment, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { clusterLabel, isFresh, type ClusterJob, type ClusterRow } from './clusters';
import { jobRefKey, type JobLink, type JobRef, type Operation, type Task, type Workspace } from './types';

const columns = { project: '研究项目', task: '具体任务', name: '作业名称', type: '任务类型', software: '软件', state: '队列状态', account: '计费账户', progress: '计算进展', directory: '工作目录' };
const defaults = ['project', 'task', 'name', 'type', 'software', 'state', 'progress', ...Object.keys(metrics)];
function useSavedSelection(storageKey: string, initial: string[]) {
  const [values, setValues] = useState<string[]>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      if (Array.isArray(stored) && stored.every(key => typeof key === 'string')) return stored;
      if (storageKey === 'chasey.tracking.fields.v2') {
        const legacy = JSON.parse(localStorage.getItem('chasey.tracking.fields.v1') ?? 'null');
        if (Array.isArray(legacy) && legacy.every(key => typeof key === 'string')) return [...new Set([...legacy, 'maxForce'])];
      }
    } catch { /* Browser storage may be disabled. */ }
    return initial;
  });
  function toggle(key: string) {
    const next = values.includes(key) ? values.filter(value => value !== key) : [...values, key];
    setValues(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Keep the choice for this visit. */ }
  }
  return [values, toggle] as const;
}

export function trackingProgress(job: ClusterJob, fields: string[], scheduler: ClusterRow['observation'], profile?: TrackingProfile, record?: JobMonitor) {
  const calc = job.calculation;
  const waiting = /^(PENDING|PD|Q|qw|hqw)$/.test(job.state);
  const snapshotMissing = job.state === '未列入当前快照';
  const entries: string[] = [];
  const native: Partial<Record<keyof typeof metrics, string>> = {};
  if (calc) {
    if (calc.maxForce !== undefined) {
      const comparison = calc.ediffg !== undefined && calc.ediffg < 0
        ? (calc.maxForce < -calc.ediffg ? ui("（低于力阈值）") : ui("（尚未低于力阈值）")) : '';
      native.maxForce = ui("可动原子最大力 ") + Number(calc.maxForce.toPrecision(5)) + ' eV/Å' + comparison;
    } else if (calc.type === 'go' && calc.basis === 'output') native.maxForce = ui("可动原子最大力 · 暂无可确认的读数");
    if (calc.convergence) native.convergence = { reached:ui("结构已收敛"), limit:ui("已达步数上限，收敛未确认"), unconfirmed:ui("尚未读到结构收敛标记") }[calc.convergence];
    if (calc.ediffg !== undefined) native.ediffg = calc.ediffg < 0 ? ui("力阈值 ") + Math.abs(calc.ediffg) + ' eV/Å'
      : calc.ediffg > 0 ? ui("能量阈值 ") + calc.ediffg + ' eV' : ui("按 NSW 步数停止");
    if (calc.step !== undefined) native.step = ui('第 {0} 步', [String(calc.step) + (calc.nsw ? ' / ' + calc.nsw : '')]);
    if (calc.energy !== undefined) native.energy = 'E0 ' + calc.energy + ' eV';
    if (calc.temperature !== undefined) native.temperature = calc.temperature + ' K';
    if (calc.images !== undefined) native.images = ui('设置 {0} 张中间图像', [calc.images]);
    if (calc.mode !== undefined) native.mode = ui('已读到第 {0} 个模式', [calc.mode]);
  }
  const nativeKeys = profile?.metrics ?? Object.keys(metrics) as (keyof typeof metrics)[];
  for (const key of nativeKeys) {
    const label = native[key];
    if (fields.includes(key) && label) entries.push(label);
  }
  const measured = fileReadings(job, profile);
  for (const f of profile?.fields ?? []) {
    const automatic = measured[f.id];
    const value = f.source ? automatic?.value : record?.readings.find(r=>r.profile===profile?.id && r.field===f.id)?.value;
    let reading: string;
    if (value !== undefined) reading = String(value) + (f.unit ? ' ' + f.unit : '');
    else if (!f.source) reading = ui("暂未填写");
    else if (automatic?.issue) reading = automatic.issue;
    else if (snapshotMissing) reading = ui("无当前作业记录");
    else if (scheduler?.scheduler !== 'Slurm') reading = ui("此队列暂不支持文件读取");
    else if (waiting) reading = ui("等待开算");
    else if (!job.directory) reading = ui("缺少工作目录");
    else reading = ui("暂无读数，可刷新作业");
    entries.push(f.name + ' · ' + reading);
  }
  if (waiting && !entries.length) entries.push(ui("等待开算"));
  else if (!waiting && (calc?.basis === 'input' || !calc && !entries.length)) entries.unshift(snapshotMissing ? ui("无当前作业记录") : ui("未读到本次运行的输出"));
  if (!entries.length) return '—';
  return <ul className="monitor-progress">{entries.map((label,i)=><li key={i}>{label}</li>)}</ul>;
}

interface Props {
  rows: ClusterRow[];
  initialHost: string;
  initialProject?: string;
  initialJob?: JobRef;
  checking: string[];
  check: (id: string) => Promise<void>;
  workspace: Workspace;
  linkJob: SaveJobLink;
  saveTracking: TrackingSave;
  checkDraft: CheckDraft;
}

export type SaveJobLink = (op: Extract<Operation, { type: 'linkJob' }>) => Promise<boolean>;

export function taskLocations(tasks: Task[]) {
  const children = new Map<string | null, Task[]>();
  for (const task of tasks) {
    const list = children.get(task.parentId) ?? [];
    list.push(task); children.set(task.parentId, list);
  }
  const locations = new Map<string, { project: Task; path: string }>();
  for (const project of children.get(null) ?? []) {
    const pending = [{ task: project, path: '' }];
    while (pending.length) {
      const { task, path } = pending.pop()!;
      locations.set(task.id, { project, path });
      for (const child of [...(children.get(task.id) ?? [])].reverse()) {
        pending.push({ task: child, path: path ? path + ' / ' + child.title : child.title });
      }
    }
  }
  return locations;
}

function ProjectPicker({ locations, project, task, select, filter }: {
  locations: ReturnType<typeof taskLocations>; project: string; task: string; filter?: boolean;
  select: (project: string, task: string) => void;
}) {
  const options = [...locations.entries()];
  return <>
    <label>{ui("研究项目")}<select aria-label={filter ? ui("筛选研究项目") : ui("关联研究项目")} value={project} onChange={e => select(e.target.value, '')}>
      <option value="">{filter ? ui("全部研究项目") : ui("选择研究项目")}</option>
      {options.filter(([,p]) => !p.path).map(([id, p]) => <option key={id} value={id}>{p.project.title}</option>)}</select></label>
    <label>{ui("具体任务")}<select aria-label={filter ? ui("筛选具体任务") : ui("关联具体任务")} value={task} disabled={!project} onChange={e => select(project, e.target.value)}>
      <option value="">{filter ? ui("项目内全部任务") : ui("仅关联项目")}</option>
      {options.filter(([,p]) => p.project.id === project && p.path).map(([id, p]) => <option key={id} value={id}>{p.path}</option>)}</select></label>
  </>;
}

function LinkEditor({ host, job, link, locations, save, close }: { host: string; job: ClusterJob; link?: JobLink;
  locations: ReturnType<typeof taskLocations>; save: SaveJobLink; close: () => void }) {
  const place = link && locations.get(link.taskId);
  const [project, setProject] = useState(place?.project.id ?? '');
  const [task, setTask] = useState(place?.path ? link!.taskId : '');
  const [busy, setBusy] = useState(false);
  async function apply(taskId: string | null) {
    setBusy(true);
    try { if (await save({ type: 'linkJob', host, jobId: job.id, submittedAt: job.submittedAt, name: job.name, taskId })) close(); }
    finally { setBusy(false); }
  }
  return <div className="tracking-tools tracking-editor">
    <ProjectPicker locations={locations} project={project} task={task} select={(p,t) => { setProject(p); setTask(t); }}/>
    <button className="button primary" disabled={busy || !project} onClick={() => void apply(task || project)}>{ui("保存关联")}</button>
    {link && <button className="text-button" disabled={busy} onClick={() => void apply(null)}>{ui("解除关联")}</button>}
    <button className="text-button" disabled={busy} onClick={close}>{ui("取消")}</button>
    {!locations.size && <small>{ui("请先在任务画布新建一个顶层任务作为研究项目。")}</small>}
  </div>;
}

export function JobTracking({ rows, initialHost, initialProject, initialJob, checking, check, workspace, linkJob, saveTracking, checkDraft }: Props) {
  const [fields, toggleField] = useSavedSelection('chasey.tracking.fields.v2', defaults);
  const [collapsedHosts, toggleHost] = useSavedSelection('chasey.tracking.collapsedHosts.v1', []);
  const [host, setHost] = useState(initialHost);
  const [focusJob, setFocusJob] = useState(initialJob);
  const [project, setProject] = useState(initialProject ?? '');
  const [task, setTask] = useState('');
  const [editing, setEditing] = useState('');
  const [monitoring,setMonitoring] = useState('');
  const [structureSource,setStructureSource] = useState<Extract<StructureSource,{kind:'job'}> | 'local' | null>(null);
  const [inspection,setInspection] = useState<CheckSelection|null>(null);
  const definitions = rawProfiles(workspace);
  const library = workspace.trackingLibrary ?? [];
  const types = profiles(workspace);
  const records = new Map((workspace.jobMonitors ?? []).map(r=>[jobRefKey(r),r]));
  const [type, setType] = useState('');
  const locations = taskLocations(workspace.tasks);
  const links = new Map((workspace.jobLinks ?? []).map(link => [jobRefKey(link), link]));
  const archivedHost = focusJob && !rows.some(row => row.id === focusJob.host) && links.has(jobRefKey(focusJob)) ? focusJob.host : '';
  const displayedRows: ClusterRow[] = archivedHost ? [...rows,{id:archivedHost,observation:null,paused:true}] : rows;
  const selected = displayedRows.filter(row => !host || row.id === host);
  const visibleColumns = (Object.keys(columns) as (keyof typeof columns)[]).filter(key => fields.includes(key));
  return <>
    <div className="tracking-tools">
      <label>{ui("主机")}<select aria-label={ui("筛选主机")} value={host} onChange={e => {setFocusJob(undefined);setHost(e.target.value);}}><option value="">{ui("全部主机")}</option>
        {displayedRows.map(row => <option key={row.id} value={row.id}>{clusterLabel(row.id)}</option>)}</select></label>
      <ProjectPicker locations={locations} project={project} task={task} filter select={(p,t) => { setFocusJob(undefined);setProject(p); setTask(t); }}/>
      <label>{ui("任务类型")}<select aria-label={ui("筛选任务类型")} value={type} onChange={e => setType(e.target.value)}><option value="">{ui("全部类型")}</option>
        {types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        <option value="unknown">{ui("未识别")}</option></select></label>
      <button type="button" className="button secondary" aria-haspopup="dialog"
        onClick={()=>setInspection({host,type:type==='unknown'?undefined:type || undefined})}>{ui("检查窗口")}</button>
      <button type="button" className="button secondary" aria-haspopup="dialog" onClick={()=>setStructureSource('local')}>{ui("结构与振动")}</button>
    </div>
    {focusJob && <p className="muted">{ui("定位作业")} {clusterLabel(focusJob.host)} · {focusJob.jobId}
      <button type="button" className="text-button" onClick={() => setFocusJob(undefined)}>{ui("查看全部筛选结果")}</button></p>}
    {structureSource && <StructureViewer rows={rows} initial={structureSource==='local'?undefined:structureSource} close={()=>setStructureSource(null)}/>}
    <TrackingTypes types={definitions} library={library} rows={rows} save={saveTracking} checkDraft={checkDraft}/>
    {inspection && <TrackingCheckDialog profiles={definitions} rows={rows} library={library} initial={inspection} check={checkDraft} close={()=>setInspection(null)}/>}
    <details className="tracking-fields"><summary>{ui("选择显示字段")}</summary>
      {([['列表字段', columns], ['计算进展中的指标', metrics]] as const).map(([legend, group]) => <fieldset key={legend}>
        <legend>{legend}</legend>
        <div className="tracking-field-options">{Object.entries(group).map(([key, label]) =>
          <label key={key}><input type="checkbox" checked={fields.includes(key)} onChange={() => toggleField(key)} />{label}</label>)}</div>
      </fieldset>)}
    </details>
    {selected.map(row => {
      const o = row.observation;
      const jobs = o?.jobs;
      const keyFor = (job: ClusterJob) => jobRefKey({ host: row.id, jobId: job.id, submittedAt: job.submittedAt });
      const items = trackingJobs(row,workspace).filter(job => {
        const link = links.get(keyFor(job));
        return (!focusJob || keyFor(job) === jobRefKey(focusJob)) && (!project || (link && locations.get(link.taskId)?.project.id === project)) && (!task || link?.taskId === task)
          && (!type || (records.get(keyFor(job))?.typeId ?? job.calculation?.type ?? 'unknown') === type);
      });
      const busy = checking.includes(row.id) || row.checking;
      const collapsed = collapsedHosts.includes(row.id) && focusJob?.host !== row.id;
      const listId = 'tracking-jobs-' + row.id;
      const hostName = clusterLabel(row.id);
      return <section className="tracking-host" key={row.id}>
        <header><div><h2><button type="button" className="tracking-host-toggle" aria-expanded={!collapsed} aria-controls={listId}
          aria-label={(collapsed ? ui("展开") : ui("收起")) + hostName + ui("的作业列表")} onClick={() => { if (focusJob?.host === row.id) { setFocusJob(undefined); if (collapsedHosts.includes(row.id)) return; } toggleHost(row.id); }}>
          <ChevronRight size={16} aria-hidden="true"/>{hostName}
        </button></h2><small>{row.id === archivedHost ? ui("历史关联 · 主机未登记 · ") : ''}{row.paused ? ui("已暂停 · ") : ''}{o ? ui("上次读取 ") + new Date(o.checkedAt).toLocaleString(undefined)
          + (isFresh(o) ? '' : ui(" · 记录已过期")) : ui("尚未读取")}</small></div>
          <button className="button secondary" disabled={!!busy || row.paused || row.login?.state === 'waiting' || row.login?.state === 'verifying'}
            onClick={() => void check(row.id)}>{busy ? ui("读取中…") : ui("刷新作业")}</button></header>
        <div id={listId} hidden={collapsed}>
        {items.length > 0 ? <div className="tracking-scroll"><table><thead><tr><th scope="col">{ui("作业号")}</th>
          {visibleColumns.map(key => <th scope="col" key={key}>{columns[key]}</th>)}</tr></thead><tbody>{items.map((job, index) => {
            const key = keyFor(job), link = links.get(key), place = link && locations.get(link.taskId);
            const record = records.get(key);
            const profile = types.find(t=>t.id===(record?.typeId ?? job.calculation?.type));
            const cells = { project: place?.project.title ?? '未关联', task: place?.path || '—',
              name: job.name ?? '未读到', type: profile ? profile.name + (record?.typeId ? '（指定）' : job.calculation?.basis === 'input' ? '（按输入）' : '') : '未识别', software: job.calculation?.software ?? '未识别',
              state: job.state, account: job.account ?? '未读到', progress: trackingProgress(job, fields, o, profile, record), directory: job.directory ?? '未读到' };
            const needRefresh = o?.scheduler === 'Slurm' && !job.submittedAt && !link;
            return <Fragment key={key + index}><tr><th scope="row">{job.id}<br/>
              <button className="text-button" disabled={needRefresh} aria-expanded={editing === key} aria-label={ui("设置作业 ") + job.id + ui(" 的关联")}
                onClick={() => setEditing(editing === key ? '' : key)}>{needRefresh ? ui("刷新后关联") : link ? ui("修改关联") : ui("关联")}</button>
              <button className="text-button" disabled={o?.scheduler==='Slurm' && !job.submittedAt} aria-expanded={monitoring===key} aria-label={ui("编辑作业 ")+job.id+ui(" 的监测")}
                onClick={()=>setMonitoring(monitoring===key?'':key)}>{ui("编辑监测")}</button>
              <button type="button" className="text-button" disabled={row.id === archivedHost} aria-label={ui("检查作业 ")+job.id+ui(" 的读数")} aria-haspopup="dialog"
                onClick={()=>setInspection({job:{host:row.id,jobId:job.id,submittedAt:job.submittedAt},type:profile?.id})}>{ui("检查读数")}</button>
              {o?.scheduler==='Slurm' && job.submittedAt && job.directory && !row.paused && <button type="button" className="text-button"
                aria-label={ui("查看作业 ")+job.id+ui(" 的结构与振动")} aria-haspopup="dialog"
                onClick={()=>setStructureSource({kind:'job',host:row.id,jobId:job.id,submittedAt:job.submittedAt!})}>{ui("查看结构")}</button>}</th>
              {visibleColumns.map(field => <td key={field}>{cells[field]}</td>)}</tr>
              {monitoring===key && <tr><td colSpan={visibleColumns.length+1}><JobMonitorEditor job={job} host={row.id} saved={record}
                types={types} save={saveTracking} close={()=>setMonitoring('')}/></td></tr>}
              {editing === key && <tr><td colSpan={visibleColumns.length + 1}><LinkEditor host={row.id} job={job} link={link}
                locations={locations} save={linkJob} close={() => setEditing('')} /></td></tr>}</Fragment>;
          })}</tbody></table></div>
          : <p>{o?.scheduler === 'direct' ? ui("此主机没有作业队列。") : !jobs ? ui("尚未读到个人作业队列。") : !jobs.total
            ? ui("队列中没有你的作业。") : ui("当前筛选条件下没有作业。")}</p>}
        {jobs && jobs.total > jobs.sample.length && <small>{ui("筛选范围为队列前")} {jobs.sample.length} {ui("条，共")} {jobs.total} {ui("条。")}</small>}
        </div>
      </section>;
    })}
    {!displayedRows.length && <p>{ui("请先在「超算资源」中添加主机。")}</p>}
  </>;
}
