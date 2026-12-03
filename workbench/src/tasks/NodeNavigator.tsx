import { ui } from './interface-language';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ListTree } from 'lucide-react';
import type { KeyboardEvent } from 'react';
import type { Task, Workspace } from './types';
import './node-navigator.css';

interface NavigatorProps {
  workspace: Workspace;
  projectId: string;
  nodeId: string;
  onNavigate: (id: string) => void;
}

interface Row {
  task: Task;
  level: number;
  position: number;
  siblings: number;
}

export function NodeNavigator(props: NavigatorProps) {
  return <ProjectNavigator key={props.projectId} {...props} />;
}

function ProjectNavigator({workspace, projectId, nodeId, onNavigate}: NavigatorProps) {
  const [opened, setOpened] = useState(() => new Set([projectId]));
  const [focused, setFocused] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const treeId = useId();
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const list = useRef<HTMLDivElement>(null);
  const mobileToggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const container = list.current;
    const active = buttons.current.get(nodeId);
    if (!container || !active || !container.clientHeight) return;
    const viewport = container.getBoundingClientRect();
    const row = active.getBoundingClientRect();
    if (row.top < viewport.top) container.scrollTop += row.top - viewport.top;
    else if (row.bottom > viewport.bottom) container.scrollTop += row.bottom - viewport.bottom;
  }, [nodeId, mobileOpen]);

  const {byId, children} = useMemo(() => {
    const byId = new Map<string, Task>();
    const children = new Map<string, Task[]>();
    for (const task of workspace.tasks) {
      byId.set(task.id, task);
      if (task.parentId === null) continue;
      const siblings = children.get(task.parentId);
      if (siblings) siblings.push(task);
      else children.set(task.parentId, [task]);
    }
    return {byId, children};
  }, [workspace.tasks]);
  const root = byId.get(projectId);
  if (!root) return null;

  const ancestors = new Set<string>();
  for (let task = byId.get(nodeId); task && task.id !== projectId && task.parentId && !ancestors.has(task.parentId); task = byId.get(task.parentId)) {
    ancestors.add(task.parentId);
  }
  const selectedId = ancestors.has(projectId) ? nodeId : projectId;
  if (selectedId === projectId) ancestors.clear();
  const expanded = (id: string) => opened.has(id) || ancestors.has(id);
  const rows: Row[] = [];
  const stack: Row[] = [{task: root, level: 1, position: 1, siblings: 1}];
  while (stack.length) {
    const row = stack.pop()!;
    rows.push(row);
    if (!expanded(row.task.id)) continue;
    const nested = children.get(row.task.id) ?? [];
    for (let i = nested.length - 1; i >= 0; i--) {
      stack.push({task: nested[i], level: row.level + 1, position: i + 1, siblings: nested.length});
    }
  }

  const tabbable = rows.some(row => row.task.id === focused) ? focused : selectedId;
  function toggle(id: string) {
    const isOpen = expanded(id);
    setOpened(previous => {
      const next = new Set(previous);
      if (isOpen) next.delete(id);
      else next.add(id);
      return next;
    });
    if (isOpen && ancestors.has(id)) onNavigate(id);
  }
  function select(id: string) {
    onNavigate(id);
    if (mobileOpen) {
      setMobileOpen(false);
      if (mobileToggle.current?.getClientRects().length) mobileToggle.current.focus();
    }
  }
  function onKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || event.nativeEvent.isComposing) return;
    const {task} = rows[index];
    let next: string | undefined;
    switch (event.key) {
      case 'ArrowUp': next = rows[index - 1]?.task.id; break;
      case 'ArrowDown': next = rows[index + 1]?.task.id; break;
      case 'Home': next = projectId; break;
      case 'End': next = rows[rows.length - 1]?.task.id; break;
      case 'ArrowRight':
        if (children.has(task.id)) {
          if (expanded(task.id)) next = children.get(task.id)?.[0].id;
          else toggle(task.id);
        }
        break;
      case 'ArrowLeft':
        if (children.has(task.id) && expanded(task.id)) toggle(task.id);
        else next = task.parentId ?? undefined;
        break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (next) buttons.current.get(next)?.focus();
  }

  return <nav className="node-nav" aria-label={ui("课题导航")}>
    <div className="node-nav-heading"><ListTree size={16} aria-hidden="true" />{ui("任务树")}</div>
    <button className="node-nav-toggle" ref={mobileToggle} type="button" aria-expanded={mobileOpen} aria-controls={treeId}
      onClick={() => setMobileOpen(!mobileOpen)}>
      <ListTree size={16} aria-hidden="true" />{ui("任务树")}
      <span>{byId.get(selectedId)?.title}</span><ChevronDown size={15} aria-hidden="true" />
    </button>
    <div ref={list} id={treeId} className={'node-nav-list' + (mobileOpen ? ' is-open' : '')} role="tree" aria-label={ui("课题任务树")}
      onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null); }}>
      {rows.map(({task, level, position, siblings}, index) => {
        const branch = children.has(task.id);
        const isOpen = expanded(task.id);
        return <button key={task.id} ref={button => { if (button) buttons.current.set(task.id, button); else buttons.current.delete(task.id); }}
          type="button" className="node-nav-item" role="treeitem" title={task.title}
          aria-label={task.title} aria-level={level} aria-posinset={position} aria-setsize={siblings}
          aria-selected={task.id === selectedId} aria-expanded={branch ? isOpen : undefined}
          tabIndex={task.id === tabbable ? 0 : -1} style={{paddingInlineStart: 4 + Math.min(level - 1, 8) * 10}}
          onFocus={() => setFocused(task.id)} onKeyDown={event => onKey(event, index)} onClick={() => select(task.id)}>
          {branch ? <span className="node-nav-caret" aria-hidden="true" title={(isOpen ? ui("折叠") : ui("展开")) + task.title}
            onClick={event => { event.stopPropagation(); toggle(task.id); }}>
            {isOpen ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
          </span> : <span className="node-nav-leaf" aria-hidden="true">·</span>}
          <span className="node-nav-title">{task.title}</span>
        </button>;
      })}
    </div>
  </nav>;
}
