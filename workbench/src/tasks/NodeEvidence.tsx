import { ui } from './interface-language';
import { useEffect, useState, type ReactNode } from 'react';
import { Activity, FolderOpen } from 'lucide-react';
import { clusterLabel, isFresh, type ClusterRow, type MonitorSnapshot } from './clusters';
import { trackingProgress } from './JobTracking';
import type { NodeState } from './node-state';
import { jobsForMembers, type ProjectDirectory } from './project-resources';
import { metricLabels, profiles } from './tracking';
import { jobRefKey, type JobRef, type Workspace } from './types';
import './node-evidence.css';

interface Props {
  node: NodeState;
  workspace: Workspace;
  request: <T>(path: string, body?: unknown) => Promise<T>;
  onFolder: (directory: ProjectDirectory) => void;
  onTracking: (host: string, projectId: string, job: JobRef) => void;
  onNode: (taskId: string) => void;
}

const metricKeys = Object.keys(metricLabels);
const dateFormat = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
const localTime = (time: string) => dateFormat.format(new Date(time));
const hostName = (host: string) => host === 'local' ? ui('本机') : clusterLabel(host);

function EvidenceList<T>({items, render, id}: {
  items: T[]; render: (item: T) => ReactNode; id: (item: T) => string;
}) {
  const [expanded, setExpanded] = useState(false);
  return <>
    <ul className="node-evidence-list">
      {(expanded ? items : items.slice(0, 4)).map(item => <li key={id(item)}>{render(item)}</li>)}
    </ul>
    {items.length > 4 && <button className="text-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? ui("收起列表") : ui("查看其余 ") + (items.length - 4) + ui(" 条")}
    </button>}
  </>;
}

export function NodeEvidence({node, workspace, request, onFolder, onTracking, onNode}: Props) {
  const project = node.breadcrumb[0];
  const hasLinks = !!workspace.jobLinks?.some(link => node.memberIds.has(link.taskId));
  const [rows, setRows] = useState<ClusterRow[] | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!hasLinks) return;
    let active = true, pending = false;
    async function load() {
      if (pending) return;
      pending = true;
      try {
        const snapshot = await request<MonitorSnapshot>('clusters/monitor');
        if (active) {
          setRows(snapshot.rows);
          setError('');
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : ui("后台暂不可用。"));
      } finally { pending = false; }
    }
    void load();
    const tick = window.setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => { active = false; window.clearInterval(tick); };
  }, [request, hasLinks, retry]);

  const jobs = jobsForMembers(workspace, node.memberIds, rows ?? []);
  const monitors = new Map(workspace.jobMonitors?.map(item => [jobRefKey(item), item]));
  const types = new Map(profiles(workspace).map(profile => [profile.id, profile]));
  const tasks = new Map(workspace.tasks.map(task => [task.id, task]));
  const jobDirectories = jobs.flatMap(({link, job}) =>
    job?.directory?.startsWith('/') ? [{link, path: job.directory}] : []);
  const runs = workspace.runs.filter(run => node.memberIds.has(run.taskId) && run.directory?.startsWith('/'));
  const directories = project.projectResources?.directories ?? [];
  function taskName(id: string) {
    const title = tasks.get(id)?.title;
    return id === node.task.id ? <strong>{title}</strong> :
      <button className="node-evidence-task" onClick={() => onNode(id)}>{title}</button>;
  }
  function folder(ref: ProjectDirectory) {
    return <button className="node-evidence-path" title={ui("打开目录 · ") + hostName(ref.host) + ' · ' + ref.path}
      onClick={() => onFolder(ref)}>{ref.path}</button>;
  }
  return <div className="node-evidence" aria-label={ui("计算与存储")}>
    <section aria-label={ui("计算读数")}>
      <header><h3><Activity size={16}/>{ui("计算读数")}</h3>{jobs.length > 0 && <small>{jobs.length} {ui("个关联作业")}</small>}</header>
      {hasLinks && error && <p className="node-evidence-warning" role="alert">{ui("未能更新主机快照。")}{error} <button className="text-button" onClick={() => setRetry(n => n + 1)}>{ui("重试")}</button></p>}
      {!jobs.length ? <p className="node-evidence-empty">{ui("本层还没有关联作业，可在「资源与监测」中关联。")}</p> :
        <EvidenceList key={node.task.id} items={jobs} id={item => jobRefKey(item.link)} render={({link, job, row}) => {
          const record = monitors.get(jobRefKey(link));
          const typeId = record?.typeId ?? job?.calculation?.type;
          const profile = typeId ? types.get(typeId) : undefined;
          const snapshot = row?.observation;
          const state = job?.state ?? (!rows ? error ? ui("快照不可用") : ui("正在读取快照") :
            !row ? ui("主机已移出监测或尚未登记") : !snapshot ? ui("尚无主机快照") : ui("未列入本次快照"));
          const retained = job && profile ? [] : (record?.readings ?? []).filter(item => !profile || item.profile === profile.id);
          return <>
            <div className="node-evidence-job-title">
              <span>{taskName(link.taskId)}{profile && <small> · {profile.name}</small>}</span>
              <button className="text-button" onClick={() => onTracking(link.host, project.id, link)}>{ui("查看作业")}</button>
            </div>
            <div className="node-evidence-meta">{hostName(link.host)} {ui("· 作业")} {link.jobId} · {state}
              {link.submittedAt && <span>{ui("提交于")} {link.submittedAt.replace('T', ' ')}</span>}</div>
            {snapshot && <small className="node-evidence-time">{ui("主机快照")} <time dateTime={snapshot.checkedAt}>{localTime(snapshot.checkedAt)}</time>
              {!isFresh(snapshot) && ui(" · 已过期")}{row?.paused && ui(" · 监测已暂停")}{!snapshot.connected && ui(" · 主机未连通")}
            </small>}
            {job && trackingProgress(job, metricKeys, snapshot ?? null, profile, record)}
            {retained.length > 0 && <ul className="monitor-progress">{retained.map(item => {
              const savedType = types.get(item.profile);
              const field = savedType?.fields.find(f => f.id === item.field);
              return <li key={item.profile + '.' + item.field}>{ui("手工记录 ·")} {savedType?.name} · {field?.name} · {item.value}{field?.unit && ' ' + field.unit}</li>;
            })}</ul>}
            {!job && !retained.length && <small className="node-evidence-time">{ui("暂无计算读数")}</small>}
          </>;
        }}/>}
    </section>
    <section aria-label={ui("存储位置")}>
      <header><h3><FolderOpen size={16}/>{ui("存储位置")}</h3></header>
      {!!jobDirectories.length && <div className="node-evidence-group">
        <h4>{ui("作业工作目录")}</h4>
        <EvidenceList key={node.task.id} items={jobDirectories} id={item => jobRefKey(item.link)} render={({link, path}) =>
          <><div>{taskName(link.taskId)} <small>{hostName(link.host)} {ui("· 作业")} {link.jobId}</small></div>
            {folder({host: link.host, path})}</>}/>
      </div>}
      {!!directories.length && <div className="node-evidence-group">
        <h4>{ui("课题目录 ·")} {project.title}</h4>
        <EvidenceList key={project.id} items={directories} id={ref => JSON.stringify([ref.host, ref.path])} render={ref =>
          <div className="node-evidence-inline-path"><small>{hostName(ref.host)}</small>{folder(ref)}</div>}/>
      </div>}
      {!!runs.length && <div className="node-evidence-group">
        <h4>{ui("本机运行目录")}</h4>
        <EvidenceList key={node.task.id} items={[...runs].reverse()} id={run => run.id} render={run =>
          <><div>{taskName(run.taskId)} <small>{localTime(run.startedAt)}</small></div>{folder({host: 'local', path: run.directory!})}</>}/>
      </div>}
      {!directories.length && !runs.length && !jobDirectories.length && <p className="node-evidence-empty">{ui("课题尚未绑定目录，本层也没有已记录的运行位置。")}</p>}
    </section>
  </div>;
}
