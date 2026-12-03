import { ui } from './interface-language';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react';
import { descendants } from './model';
import type { Operation, Task, Workspace } from './types';

export type MoveTask = Extract<Operation, {type: 'moveTask'}>;
export type InsertPosition = NonNullable<Extract<Operation, {type:'addTask'}>['relativeTo']>;
interface Props {
  task: Task;
  workspace: Workspace;
  busy: boolean;
  onClose: () => void;
  onInsert: (task: Task, side: InsertPosition['side']) => void;
  onMove: (operation: MoveTask) => Promise<void>;
  onDelete: (id: string) => void;
}

export function TaskTreeActions({task, workspace, busy, onClose, onInsert, onMove, onDelete}: Props) {
  const [target, setTarget] = useState(task.parentId ?? '');
  const [error, setError] = useState('');
  const [moving, setMoving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => node?.close();
  }, []);
  const siblings = workspace.tasks.filter(item => item.parentId === task.parentId);
  const index = siblings.findIndex(item => item.id === task.id);
  const options = useMemo(() => {
    const excluded = new Set([task.id, ...descendants(workspace,task.id)]);
    const byId = new Map(workspace.tasks.map(item => [item.id,item]));
    const parents = new Set(workspace.tasks.map(item => item.parentId));
    const running = new Set(workspace.runs.filter(run => run.status === 'running').map(run => run.taskId));
    return workspace.tasks.filter(item => !excluded.has(item.id) && !running.has(item.id) && item.status !== 'running'
      && (item.status !== 'done' || parents.has(item.id))).map(item => {
      const path = [item.title];
      for (let ancestor = byId.get(item.parentId ?? ''); ancestor; ancestor = byId.get(ancestor.parentId ?? '')) path.unshift(ancestor.title);
      return {id:item.id, label:path.join(' › ')};
    });
  }, [workspace, task.id]);
  async function move(parentId: string | null, relativeTo?: InsertPosition) {
    if (busy || moving) return;
    setMoving(true); setError('');
    try { await onMove({type:'moveTask',id:task.id,parentId,relativeTo}); onClose(); }
    catch (reason) { setError((reason as Error).message); }
    finally { setMoving(false); }
  }
  return <dialog className="tree-actions-dialog" ref={dialog} aria-labelledby="arrange-task-heading"
    onCancel={event => {event.preventDefault(); if (!moving) onClose();}}>
    <div className="tree-actions-heading"><h2 id="arrange-task-heading">{ui("整理")}{task.parentId ? ui("任务") : ui("项目")}</h2>
      <button className="icon-button" title={ui("关闭整理窗口")} disabled={moving} onClick={onClose}><X size={17}/></button></div>
    <p className="tree-action-name">{task.title}</p>
    <fieldset disabled={busy || moving}><legend>{ui("同级位置")}</legend>
      <div className="tree-action-buttons">
        <button className="button secondary" onClick={() => onInsert(task, 'before')}><Plus size={14}/>{ui("在上方插入")}</button>
        <button className="button secondary" onClick={() => onInsert(task, 'after')}><Plus size={14}/>{ui("在下方插入")}</button>
        <button className="button secondary" disabled={index <= 0} onClick={() => void move(task.parentId,{siblingId:siblings[index-1].id,side:'before'})}><ArrowUp size={14}/>{ui("上移一位")}</button>
        <button className="button secondary" disabled={index === siblings.length-1} onClick={() => void move(task.parentId,{siblingId:siblings[index+1].id,side:'after'})}><ArrowDown size={14}/>{ui("下移一位")}</button>
      </div>
    </fieldset>
    <fieldset disabled={busy || moving}><legend>{ui("移动整棵子树")}</legend>
      <label>{ui("新的上级")}<select value={target} onChange={e => setTarget(e.target.value)}>
        <option value="">{ui("项目列表（作为总任务）")}</option>
        {options.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>
      <button className="button lavender" disabled={target === (task.parentId ?? '') || !!target && !options.some(item => item.id === target)}
        onClick={() => void move(target || null)}>{ui("移到这里")}</button>
    </fieldset>
    {error && <p role="alert" className="notice amber">{error}</p>}
    <button className="delete-button" disabled={busy || moving} onClick={() => onDelete(task.id)}><Trash2 size={14}/>{ui("删除")}{task.parentId ? ui("任务") : ui("项目")}…</button>
  </dialog>;
}
