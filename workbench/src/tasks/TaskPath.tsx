import { ui } from './interface-language';
import { useEffect, useMemo, useRef } from 'react';
import { Check, ChevronRight, Layers3 } from 'lucide-react';
import { ancestors, blockingTasks, effectiveStatus } from './model';
import type { Task, Workspace } from './types';
import './task-search.css';

const labels = { todo: ui("待开始"), running: ui("进行中"), failed: ui("待处理"), done: ui("已完成") };
export function pathStages(tasks: Task[], workspace: Workspace): Task[][] {
  const ids = new Set(tasks.map(t => t.id));
  const outgoing = new Map(tasks.map(t => [t.id, [] as string[]]));
  const remaining = new Map(tasks.map(t => [t.id, 0]));
  for (const {source, target} of workspace.dependencies) {
    if (ids.has(source) && ids.has(target)) {
      outgoing.get(source)!.push(target);
      remaining.set(target, remaining.get(target)! + 1);
    }
  }
  const stages: Task[][] = [];
  let ready = tasks.filter(t => remaining.get(t.id) === 0);
  while (ready.length) {
    stages.push(ready);
    const next = new Set<string>();
    for (const t of ready) for (const id of outgoing.get(t.id)!) {
      const count = remaining.get(id)! - 1;
      remaining.set(id, count);
      if (count === 0) next.add(id);
    }
    ready = tasks.filter(t => next.has(t.id));
  }
  return stages;
}
interface Props {
  workspace: Workspace; scopeId: string | null; selectedId: string | null;
  projectId?: string; query: string; filter: string; onScope: (id: string) => void;
  onSelect: (id: string) => void; onLocate: (id: string) => void; onAddRoot: () => void;
}
export function TaskSearchResults({ workspace, query, filter, onLocate }: Pick<Props, 'workspace' | 'query' | 'filter' | 'onLocate'>) {
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const byId = new Map(workspace.tasks.map(t => [t.id, t]));
    return workspace.tasks.filter(t => [t.title, t.description, t.notes].some(text => text.toLowerCase().includes(needle)))
      .filter(t => filter === 'all' || (filter === 'blocked'
        ? blockingTasks(workspace, t.id).length > 0 : effectiveStatus(workspace, t.id) === filter))
      .map(task => ({ task, path: ancestors(workspace, task.id).reverse().map(id => byId.get(id)!.title).join(' › ') }));
  }, [workspace, query, filter]);
  return <section className="task-search-results" aria-label={ui("任务搜索结果")}>
    <p role="status">{ui("全部项目 ·")} {matches.length} {ui("个匹配任务")}</p>
    {matches.map(({task, path}) => <button className="task-search-result" key={task.id} onClick={() => onLocate(task.id)}>
      <span><strong>{task.title}</strong><small>{path || ui("项目总任务")}</small></span><ChevronRight size={15} aria-hidden="true"/>
    </button>)}
  </section>;
}
export function TaskPath({ workspace, projectId, scopeId, selectedId, query, filter, onScope, onSelect, onLocate, onAddRoot }: Props) {
  const boardRef = useRef<HTMLElement>(null);
  const roots = workspace.tasks.filter(t => !t.parentId);
  const scope = workspace.tasks.find(t => t.id === scopeId) ?? roots.find(t => t.id === projectId) ?? roots[0];
  const chain: Task[] = [];
  for (let t: Task | undefined = scope; t; t = workspace.tasks.find(p => p.id === t!.parentId)) chain.unshift(t);
  const stages = useMemo(() => {
    if (!scope) return [];
    const children = workspace.tasks.filter(t => t.parentId === scope.id);
    return pathStages(children.length ? children : [scope], workspace);
  }, [workspace, scope]);
  useEffect(() => {
    if (selectedId && !query.trim()) boardRef.current?.querySelector('.path-card.chosen')?.scrollIntoView?.({block:'nearest'});
  }, [selectedId, scope?.id, query, filter]);
  if (!scope) return <section className="path-board"><button className="button primary" onClick={onAddRoot}>{ui("创建第一个任务")}</button></section>;
  if (query.trim()) return <section className="path-board"><div className="path-content">
    <TaskSearchResults workspace={workspace} query={query} filter={filter} onLocate={onLocate}/>
  </div></section>;
  const groups = stages.map((tasks, i) => ({
    number: i + 1,
    items: tasks.map(task => ({task, status: effectiveStatus(workspace, task.id), blockers: blockingTasks(workspace, task.id)}))
      .filter(({status, blockers}) => filter === 'all' || (filter === 'blocked' ? !!blockers.length : status === filter)),
  })).filter(group => group.items.length);
  return <section ref={boardRef} className="path-board" aria-label={ui("任务路径")}>
    <div className="path-content"><div className="path-scope">{!projectId && <label>{ui("研究目标")}<select value={chain[0].id} onChange={e => onScope(e.target.value)}>
      {roots.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</select></label>}
      {chain.length > 1 && <nav aria-label={ui("子任务位置")}>{chain.map((t,i) => <span key={t.id}>{i > 0 && <ChevronRight size={12}/>}
        {i < chain.length-1 ? <button onClick={() => onScope(t.id)}>{t.title}</button> : t.title}</span>)}</nav>}
    </div>
    {groups.length ? <ol className="path-stages">{groups.map(({number,items}) => <li key={number} className="path-stage">
      <span className="path-number" aria-label={ui("本层第 ")+number+ui(" 步")}>{String(number).padStart(2,'0')}</span>
      <div className="path-cards">{items.map(({task,status,blockers}) => {
        const n = workspace.tasks.filter(t => t.parentId === task.id).length;
        return <article key={task.id} className={'path-card'+(task.id === selectedId ? ' chosen' : '')}>
          <button className="path-open" aria-label={ui("查看任务：")+task.title} aria-pressed={task.id === selectedId} onClick={() => onSelect(task.id)}>
            <span className="path-card-text"><strong>{task.title}</strong>{blockers.length > 0 && <small>{ui("等待")} {blockers[0].title}{blockers.length > 1 ? ui(" 等 ")+blockers.length+ui(" 项") : ''}</small>}</span>
            <span className={'status-tag '+(blockers.length ? 'blocked' : status)}>{status === 'done' && <Check size={12}/>}{blockers.length ? ui("等待中") : labels[status]}</span>
          </button>
          {n > 0 && <button className="path-drill" onClick={() => onScope(task.id)}><Layers3 size={13}/>{n} {ui("个子任务")}<ChevronRight size={13}/></button>}
        </article>;
      })}</div></li>)}</ol> : <p className="path-no-results">{ui("当前层级没有符合筛选条件的任务。")}</p>}
    </div>
  </section>;
}
