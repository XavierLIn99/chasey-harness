import { ui } from './interface-language';
import { useMemo, useState } from 'react';
import { Check, ChevronRight, Plus, X } from 'lucide-react';
import { effectiveStatus, prerequisiteCandidates } from './model';
import type { Operation, Task, Workspace } from './types';

export function TaskRelations({workspace, task, commit, onSelect, busy}: {
  workspace: Workspace; task: Task; commit: (op: Operation) => Promise<void>; onSelect:(id:string)=>void; busy:boolean;
}) {
  const [choice, setChoice] = useState('');
  const candidates = useMemo(() => prerequisiteCandidates(workspace, task.id), [workspace, task.id]);
  const selected = candidates.some(t => t.id === choice) ? choice : '';
  const ancestors = new Set<string>([task.id]);
  for (let id = task.parentId; id;) {
    ancestors.add(id); id = workspace.tasks.find(t => t.id === id)?.parentId ?? null;
  }
  const direct = workspace.dependencies.filter(e => e.target === task.id);
  const previous = new Set(workspace.dependencies.filter(e => ancestors.has(e.target)).map(e => e.source));
  const following = new Set(workspace.dependencies.filter(e => e.source === task.id).map(e => e.target));
  function list(ids: Set<string>, direction: 'before' | 'after') {
    if (!ids.size) return <p>{direction === 'before' ? ui("没有前置任务") : ui("没有直接后续")}</p>;
    return workspace.tasks.filter(t => ids.has(t.id)).map(t => {
      const inherited = direction === 'before' && !direct.some(e => e.source === t.id);
      const done = effectiveStatus(workspace,t.id) === 'done';
      return <button key={t.id} className="relation-jump" disabled={busy} onClick={() => onSelect(t.id)}><span>{t.title}</span>
        {inherited && <small>{ui("来自上级")}</small>}{done && <Check size={14} aria-label={ui("已完成")}/>}<ChevronRight size={13}/></button>;
    });
  }
  return <section className="relation-panel" aria-label={ui("任务先后关系")}>
    <div className="relation-line"><strong>{ui("先完成")}</strong><div>{list(previous,'before')}</div></div>
    <div className="relation-line"><strong>{ui("后续任务")}</strong><div>{list(following,'after')}</div></div>
    <details><summary>{ui("编辑前置依赖")}</summary>
      {direct.map(e => <div className="dependency-row" key={e.id}><span>{workspace.tasks.find(t => t.id === e.source)?.title}</span>
        <button className="icon-button" disabled={busy} aria-label={ui("移除依赖：")+workspace.tasks.find(t => t.id === e.source)?.title} onClick={() => void commit({type:'removeDependency',id:e.id})}><X size={13}/></button></div>)}
      <div className="inline-field"><select aria-label={ui("选择前置任务")} value={selected} disabled={!candidates.length} onChange={e=>setChoice(e.target.value)}><option value="">{candidates.length ? ui("选择前置任务…") : ui("没有可添加的前置任务")}</option>
        {candidates.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</select>
        <button className="button secondary square" disabled={!selected || busy} title={ui("添加依赖")} onClick={()=>void commit({type:'addDependency',source:selected,target:task.id}).then(()=>setChoice(''))}><Plus size={15}/></button></div>
    </details>
  </section>;
}
