import { ui } from './interface-language';
import { useEffect, useState } from 'react';
import { ArrowLeft, Download, FileText, GitBranch } from 'lucide-react';
import type { WorkflowRequest } from './WorkflowSources';
import type { Task } from './types';
import { WorkflowPlanEditor, type CreateWorkflowPlan, type WorkflowPlanPreview } from './WorkflowPlanEditor';

const endpoint = 'v1/workflow-packages/dft-skill-platform';
const groups = { workflows: '计算流程', pipelines: '组合方案', skills: '技能', documents: '使用文档' } as const;
type Group = keyof typeof groups;
interface PackageFile { name: string; path: string }
interface PackageIndex {
  name: string;
  version: string;
  source: string;
  workflows: PackageFile[];
  pipelines?: PackageFile[];
  skills: PackageFile[];
  documents: PackageFile[];
}

function usePackageFile<T>(request: WorkflowRequest, path: string) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    setData(undefined);
    request<T>(path).then(result => {
      if (active) setData(result);
    }).catch((reason: Error) => {
      if (active) setError(reason.message || ui("读取失败，请重试。"));
    });
    return () => { active = false; };
  }, [request, path, attempt]);
  return { data, error, retry: () => setAttempt(n => n + 1) };
}

function ReadError({ message, retry }: { message: string; retry: () => void }) {
  return <p className="notice amber" role="alert">{message} <button className="text-button" onClick={retry}>{ui("重试")}</button></p>;
}

function FilePreview({ request, file, plan }: { request: WorkflowRequest; file: PackageFile; plan?: () => void }) {
  const { data, error, retry } = usePackageFile<{ text: string }>(request, endpoint + '/file?path=' + encodeURIComponent(file.path));
  return <section className="wf-package-preview" aria-label={ui("原文件预览")}>
    <div className="wf-heading"><h2>{file.name}</h2>
      {plan && <button type="button" className="button primary" onClick={plan}><GitBranch size={15}/>{ui("用这套流程创建任务")}</button>}
    </div>
    <code className="wf-package-path">{file.path}</code>
    {error ? <ReadError message={error} retry={retry}/> : data
      ? <pre tabIndex={0} aria-label={ui("原文件内容")}>{data.text}</pre>
      : <p className="wf-muted" role="status">{ui("正在读取原文件…")}</p>}
  </section>;
}

interface PackageProps {
  request: WorkflowRequest;
  close: () => void;
  tasks: Task[];
  onCreatePlan: CreateWorkflowPlan;
}

function PlanPreview({ request, file, tasks, onCreatePlan, close }: PackageProps & { file: PackageFile }) {
  const { data, error, retry } = usePackageFile<WorkflowPlanPreview>(request, endpoint + '/plan?path=' + encodeURIComponent(file.path));
  return <>
    <header className="wf-heading"><h1>{ui("预览画布任务")}</h1></header>
    <p className="wf-muted">{file.name} · <code>{file.path}</code></p>
    {data ? <WorkflowPlanEditor plan={data} sourcePath={file.path} tasks={tasks} create={onCreatePlan} cancel={close}/> : <>
      {error ? <ReadError message={error} retry={retry}/> : <p className="wf-muted" role="status">{ui("正在读取原版流程的步骤…")}</p>}
      <button type="button" className="button secondary" onClick={close}>{ui("取消")}</button>
    </>}
  </>;
}

export function WorkflowPackage({ request, close, tasks, onCreatePlan }: PackageProps) {
  const { data, error, retry } = usePackageFile<PackageIndex>(request, endpoint);
  const [group, setGroup] = useState<Group>('workflows');
  const [selectedPath, setSelectedPath] = useState('');
  const [editing, setEditing] = useState<PackageFile>();
  const files = data?.[group] ?? [];
  const selected = files.find(f => f.path === selectedPath) ?? files[0];

  if (editing) return <PlanPreview file={editing} request={request} tasks={tasks} onCreatePlan={onCreatePlan}
    close={() => setEditing(undefined)}/>;

  return <>
    <button className="text-button" onClick={close}><ArrowLeft size={15}/>{ui("返回流程库")}</button>
    <header className="wf-heading">
      <h1>{ui("计算工具包")}</h1>
      {data && <a className="button secondary" href={'/api/' + endpoint + '/archive'} download><Download size={16}/>{ui("下载原版工具包")}</a>}
    </header>
    {error ? <ReadError message={error} retry={retry}/> : data ? <section className="wf-card">
      <div className="wf-package-title"><h2>{data.name}</h2><span>v{data.version}</span></div>
      <p className="wf-muted">{ui("原包来源")} <code>{data.source}</code></p>
      <div className="wf-tabs" role="group" aria-label={ui("工具包文件类型")}>
        {(Object.keys(groups) as Group[]).map(key => <button key={key} aria-pressed={key === group}
          onClick={() => {setGroup(key);setSelectedPath('');}}>{groups[key]} · {data[key]?.length ?? 0}</button>)}
      </div>
      {selected ? <div className="wf-package-layout">
        <nav className="wf-package-list" aria-label={groups[group]}>
          {files.map(file => <button key={file.path} type="button" aria-pressed={selected.path === file.path}
            onClick={() => setSelectedPath(file.path)}><FileText size={15}/><span>{file.name}</span></button>)}
        </nav>
        <FilePreview key={selected.path} file={selected} request={request}
          plan={group === 'workflows' || group === 'pipelines' ? () => setEditing(selected) : undefined}/>
      </div> : <p className="wf-muted">{ui("原包中没有此类文件。")}</p>}
    </section> : <p className="wf-muted" role="status">{ui("正在读取本机工具包…")}</p>}
  </>;
}
