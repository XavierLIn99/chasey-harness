import { ui } from './interface-language';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ChevronRight, PencilLine, Plus, Server } from 'lucide-react';
import { NodeNavigator } from './NodeNavigator';
import { NodeEvidence } from './NodeEvidence';
import { getNodeState, type NodeChildState } from './node-state';
import type { ProjectDirectory } from './project-resources';
import type { JobRef, TaskStatus, Workspace } from './types';
import './node-status-window.css';

interface Props {
  workspace: Workspace;
  projectId: string;
  nodeId: string;
  request: <T>(path: string, body?: unknown) => Promise<T>;
  onNavigate: (id: string) => void;
  onEdit: (id: string) => void;
  onAddChild: (id: string) => void;
  onResources: () => void;
  onFolder: (directory: ProjectDirectory) => void;
  onTracking: (host: string, projectId: string, job: JobRef) => void;
}

const labels: Record<TaskStatus, string> = { todo: ui("待开始"), running: ui("进行中"), done: ui("已完成"), failed: ui("待处理") };

function Status({ item }: {item: NodeChildState}) {
  const partial = item.status === 'todo' && item.leafCounts.done > 0;
  return <span className={'status-tag ' + (partial ? 'running' : item.status)}>{partial ? ui("部分完成") : labels[item.status]}</span>;
}

export function NodeStatusWindow({ workspace, projectId, nodeId, request, onNavigate, onEdit, onAddChild, onResources, onFolder, onTracking }: Props) {
  const node = useMemo(() => getNodeState(workspace, nodeId), [workspace, nodeId]);
  const scrollArea = useRef<HTMLElement>(null);
  const [expandedIssues, setExpandedIssues] = useState(false);
  const [expandedSteps, setExpandedSteps] = useState(false);
  useEffect(() => {
    if (scrollArea.current) scrollArea.current.scrollTop = 0;
    setExpandedIssues(false);
    setExpandedSteps(false);
  }, [nodeId]);
  if (!node) return null;
  const { task, children, leafCounts, issues } = node;
  const ancestors = node.breadcrumb.slice(0, -1);
  const completedSteps = children.filter(child => child.status === 'done').length;
  return <div className="node-status-layout">
    <NodeNavigator workspace={workspace} projectId={projectId} nodeId={nodeId} onNavigate={onNavigate}/>
    <section className="node-status-scroll" ref={scrollArea} aria-label={ui("工作状态")}>
      <div className="node-status-body">
        <header className="node-status-header">
          {ancestors.length > 0 && <nav aria-label={ui("任务层级")} className="node-status-crumbs">
            {ancestors.map(item => <Fragment key={item.id}><button onClick={() => onNavigate(item.id)}>{item.title}</button><ChevronRight size={12} aria-hidden="true"/></Fragment>)}
            <span aria-current="page">{task.title}</span>
          </nav>}
          <div className="node-status-heading">
            <h2>{ancestors.length ? task.title : ui("课题进展")}</h2>{children.length > 0 && <Status item={node}/>}
            <button className="node-status-action" onClick={() => onEdit(task.id)}><PencilLine size={14}/>{ui("任务详情")}</button>
          </div>
          {task.description && <p className="node-status-goal">{task.description}</p>}
          {node.blockers.length > 0 && <div className="node-status-prereqs"><span>{ui("等待前置任务")}</span>{node.blockers.map(item => <button key={item.id} onClick={() => onNavigate(item.id)}>{item.title}</button>)}</div>}
        </header>

        <section className="node-status-panel" aria-label={children.length ? ui("下一级进度") : ui("当前任务")}>
          <div className="node-status-section-head"><h3>{children.length ? ui("下一级进度") : ui("当前任务")}</h3>
            <button className="node-status-action" onClick={() => onAddChild(task.id)}><Plus size={14}/>{ui("添加子任务")}</button>
          </div>
          {children.length ? <>
            <div className="node-status-total"><span>{ui("已完成")} <strong>{completedSteps} / {children.length}</strong> {ui("个步骤")}</span><span>{ui("末级任务完成")} {leafCounts.done} / {leafCounts.total}</span></div>
            <progress aria-label={ui("末级任务完成数")} value={leafCounts.done} max={leafCounts.total}/>
            <div className="node-status-steps">{(expandedSteps ? children : children.slice(0, 6)).map(child => <button key={child.task.id} onClick={() => onNavigate(child.task.id)} aria-label={ui("查看步骤：") + child.task.title}>
              <span className="node-status-step-title">{child.task.title}</span>
              <small>{child.leafCounts.blocked ? child.leafCounts.blocked + ui(" 项等待依赖 · ") : ''}{child.leafCounts.done} / {child.leafCounts.total} {ui("完成")}</small>
              <Status item={child}/><ChevronRight size={15} aria-hidden="true"/>
            </button>)}</div>
            {children.length > 6 && <button className="node-status-action" aria-expanded={expandedSteps} onClick={() => setExpandedSteps(!expandedSteps)}>{expandedSteps ? ui("收起步骤") : ui("查看全部 ") + children.length + ui(" 个步骤")}</button>}
          </> : <div className="node-status-leaf">
            <span>{ui("任务状态")} <strong>{labels[node.status]}</strong></span>
            {task.updatedAt && <span>{ui("任务记录更新")} <time dateTime={task.updatedAt}>{new Date(task.updatedAt).toLocaleString(undefined, {year:'numeric', month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit'})}</time></span>}
          </div>}
        </section>
        {children.length > 0 && issues.length > 0 && <section className="node-status-panel node-status-issues" aria-label={ui("需要关注")}>
          <div className="node-status-section-head"><h3><AlertCircle size={16}/>{ui("需要关注")} <small>{issues.length}</small></h3></div>
          {(expandedIssues ? issues : issues.slice(0, 4)).map(issue => <button className="node-status-issue" key={issue.task.id} onClick={() => onNavigate(issue.task.id)}>
            <span>{issue.task.title}</span><small>{[issue.kind === 'failed' ? '待处理' : '', issue.blockers.length ? '等待 ' + issue.blockers.map(b => b.title).join('、') : ''].filter(Boolean).join(' · ')}</small><ChevronRight size={14}/>
          </button>)}
          {issues.length > 4 && <button className="node-status-action" aria-expanded={expandedIssues} onClick={() => setExpandedIssues(!expandedIssues)}>{expandedIssues ? ui("收起") : ui("查看全部 ") + issues.length + ui(" 项")}</button>}
        </section>}
        {task.notes && <details className="node-status-panel node-status-notes"><summary>{ui("研究笔记")}</summary><p>{task.notes}</p></details>}
        <NodeEvidence node={node} workspace={workspace} request={request} onFolder={onFolder} onTracking={onTracking} onNode={onNavigate}/>
        <button className="node-status-resource" onClick={onResources}><Server size={15}/>{ui("管理课题资源与作业关联")}<ChevronRight size={14}/></button>
      </div>
    </section>
  </div>;
}
