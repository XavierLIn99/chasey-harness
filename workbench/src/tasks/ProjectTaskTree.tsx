import { ui } from './interface-language';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Circle, FileText, Folder, FolderOpen, MoreHorizontal, Plus } from 'lucide-react';
import { taskStatuses } from './model';
import type { Task, Workspace } from './types';
import './project-task-tree.css';

const statusText = { todo: ui("待开始"), running: ui("进行中"), done: ui("已完成"), failed: ui("待处理") };
const expansionKey = 'chasey-project-tree-expanded-v1';

function readExpanded(): Set<string> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(expansionKey) || '[]');
    return new Set(Array.isArray(value) ? value.filter(id => typeof id === 'string') : []);
  } catch { return new Set(); }
}

interface Props {
  workspace: Workspace;
  selectedId: string | null;
  projectId?: string;
  filter: string;
  onSelect: (id: string) => void;
  onAddChild: (id: string) => void;
  onAddProject: () => void;
  onManage: (id: string) => void;
}

export function ProjectTaskTree({workspace, projectId, selectedId, filter, onSelect, onAddChild, onAddProject, onManage}: Props) {
  const [expanded, setExpanded] = useState(readExpanded);
  const section = useRef<HTMLElement>(null);
  const tree = useMemo(() => {
    const byId = new Map(workspace.tasks.map(task => [task.id, task]));
    const children = new Map<string | null, Task[]>();
    for (const task of workspace.tasks) {
      const list = children.get(task.parentId);
      if (list) list.push(task);
      else children.set(task.parentId, [task]);
    }
    const statuses = taskStatuses(workspace);
    const blocked = new Set<string>();
    const pending = workspace.dependencies.filter(edge => statuses.get(edge.source) !== 'done').map(edge => edge.target);
    for (let i = 0; i < pending.length; i++) {
      const id = pending[i];
      if (blocked.has(id)) continue;
      blocked.add(id);
      for (const child of children.get(id) ?? []) pending.push(child.id);
    }
    return {byId, children, statuses, blocked};
  }, [workspace]);
  const visible = useMemo(() => {
    if (filter === 'all') return null;
    const found = new Set<string>();
    for (const task of workspace.tasks) {
      if (filter === 'blocked' ? !tree.blocked.has(task.id) : tree.statuses.get(task.id) !== filter) continue;
      for (let item: Task | undefined = task; item && !found.has(item.id); item = tree.byId.get(item.parentId ?? '')) found.add(item.id);
    }
    return found;
  }, [workspace, filter, tree]);

  useEffect(() => {
    try { sessionStorage.setItem(expansionKey, JSON.stringify([...expanded])); } catch { /* Browsing can continue without remembering expansion. */ }
  }, [expanded]);
  // Polls replace the workspace object. Only reveal on a new selection, so a user can fold it again.
  const selectedPath = selectedId ? [selectedId] : [];
  for (let item = tree.byId.get(selectedId ?? ''); item?.parentId; item = tree.byId.get(item.parentId)) selectedPath.push(item.parentId);
  const lineage = JSON.stringify(selectedPath);
  const currentTree = useRef(tree);
  currentTree.current = tree;
  useEffect(() => {
    if (!selectedId) return;
    const index = currentTree.current;
    setExpanded(previous => {
      const next = new Set(previous);
      let task = index.byId.get(selectedId);
      if (task && index.children.has(task.id)) next.add(task.id);
      while (task?.parentId) { next.add(task.parentId); task = index.byId.get(task.parentId); }
      return next;
    });
    const frame = requestAnimationFrame(() => section.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({block:'nearest'}));
    return () => cancelAnimationFrame(frame);
  }, [selectedId, lineage]);

  function toggle(id: string) {
    setExpanded(previous => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function rows(parentId: string | null): React.ReactNode {
    return (tree.children.get(parentId) ?? []).filter(task => (!projectId || parentId !== null || task.id === projectId) && (!visible || visible.has(task.id))).map(task => {
      const children = tree.children.get(task.id) ?? [];
      const open = !!children.length && (visible !== null || expanded.has(task.id));
      const status = tree.statuses.get(task.id)!;
      const blocked = status !== 'done' && tree.blocked.has(task.id);
      const active = workspace.runs.some(run => run.taskId === task.id && run.status === 'running');
      const canSplit = !active && task.status !== 'running' && (task.status !== 'done' || children.length > 0);
      const Icon = parentId === null ? (open ? FolderOpen : Folder) : children.length ? Folder : FileText;
      return <li key={task.id}>
        <div className={'project-tree-row' + (task.id === selectedId ? ' chosen' : '')}>
          {children.length ? <button type="button" className="tree-disclosure" aria-label={(open ? ui("收起") : ui("展开")) + '：' + task.title}
            aria-expanded={open} disabled={visible !== null} onClick={() => toggle(task.id)}>
            {open ? <ChevronDown size={15}/> : <ChevronRight size={15}/>}
          </button> : <span className="tree-leaf"><Circle size={5}/></span>}
          <button type="button" className="tree-open-task" aria-current={task.id === selectedId} aria-label={ui("查看任务：") + task.title} onClick={() => onSelect(task.id)}>
            <Icon size={17}/><span>{task.title}</span>
          </button>
          {children.length > 0 && <small className="tree-child-count" title={ui("直接子任务")}>{children.length} {ui("项")}</small>}
          <span className={'status-tag ' + (blocked ? 'blocked' : status)}>{blocked ? ui("等待依赖") : statusText[status]}</span>
          <button type="button" className="tree-add" disabled={!canSplit} title={canSplit ? ui("添加子任务") : ui("任务执行中或已完成")} aria-label={ui("为“") + task.title + ui("”添加子任务")} onClick={() => onAddChild(task.id)}><Plus size={15}/></button>
          <button type="button" className="tree-add" title={ui("整理任务")} aria-haspopup="dialog" aria-label={ui("整理任务：") + task.title} onClick={() => onManage(task.id)}><MoreHorizontal size={16}/></button>
        </div>
        {open && <ul>{rows(task.id)}</ul>}
      </li>;
    });
  }

  const roots = tree.children.get(null) ?? [];
  return <section ref={section} className="project-task-tree" aria-label={ui("项目任务树")}>
    <div className="project-tree-content">
      <header><h2>{projectId ? ui("课题任务树") : ui("项目任务树")}</h2>{!projectId && <span>{roots.length} {ui("个项目")}</span>}</header>
      {!roots.length ? <button className="button primary" onClick={onAddProject}><Plus size={15}/>{ui("创建第一个项目")}</button> :
        visible?.size === 0 ? <p className="path-no-results">{ui("没有符合此状态的任务。")}</p> :
          <ul className="project-tree-roots">{rows(null)}</ul>}
    </div>
  </section>;
}
