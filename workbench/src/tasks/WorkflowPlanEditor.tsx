import { ui } from './interface-language';
import { useRef, useState, type FormEvent } from 'react';
import { GitBranch } from 'lucide-react';
import type { Operation, Task } from './types';

export interface WorkflowPlanPreview {
  title: string;
  description: string;
  steps: { id: string; title: string; description: string; optional?: boolean }[];
}

export type CreateWorkflowPlan = (operation: Extract<Operation, { type: 'addWorkflowPlan' }>) => Promise<void>;

interface EditorProps {
  plan: WorkflowPlanPreview;
  sourcePath: string;
  tasks: Task[];
  create: CreateWorkflowPlan;
  cancel: () => void;
}

export function WorkflowPlanEditor({ plan, sourcePath, tasks, create, cancel }: EditorProps) {
  const [rootId] = useState(() => crypto.randomUUID());
  const [title, setTitle] = useState(plan.title);
  const [description, setDescription] = useState(plan.description);
  const [parentId, setParentId] = useState('');
  const [steps, setSteps] = useState(() => plan.steps.map(step => ({ ...step, included: !step.optional })));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submitting = useRef(false);
  const included = steps.filter(step => step.included);
  const taskNames = new Map(tasks.map(task => [task.id, task.title]));
  const parentIds = new Set(tasks.map(task => task.parentId));
  const parents = tasks.filter(task => task.status !== 'running' && (task.status !== 'done' || parentIds.has(task.id)));
  const parentUnavailable = Boolean(parentId) && !parents.some(task => task.id === parentId);
  const canCreate = title.trim() && included.length > 0 && included.every(step => step.title.trim()) && !parentUnavailable;

  function updateStep(id: string, patch: {title?: string; description?: string; included?: boolean}) {
    setSteps(current => current.map(step => step.id === id ? { ...step, ...patch } : step));
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || !canCreate) return;
    submitting.current = true;
    setSaving(true);
    setError('');
    try {
      await create({
        type: 'addWorkflowPlan', rootId, title: title.trim(), description: description.trim(), parentId: parentId || null,
        sourcePath, steps: included.map((step, index) => ({
          id: step.id, title: step.title.trim(), description: step.description.trim(),
          dependsOn: index ? [included[index - 1].id] : [],
        })),
      });
      cancel();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : ui("创建失败，请重试。"));
      submitting.current = false;
      setSaving(false);
    }
  }

  return <form onSubmit={e => void submit(e)} className="wf-card wf-plan-form">
    <fieldset className="wf-fieldset" disabled={saving}>
      <div className="wf-form">
        <div className="wf-plan-fields">
          <label>{ui("任务名称")}<input required maxLength={240} value={title} onChange={e => setTitle(e.target.value)}/></label>
          <label>{ui("上级任务")}<select aria-label={ui("上级任务")} value={parentId} onChange={e => setParentId(e.target.value)}>
            <option value="">{ui("新建为根任务")}</option>
            {parentUnavailable && <option value={parentId} disabled>{ui("上级任务已不可用，请重新选择")}</option>}
            {parents.map(task => <option key={task.id} value={task.id}>
              {task.parentId ? taskNames.get(task.parentId) + ' › ' : ''}{task.title}
            </option>)}
          </select></label>
        </div>
        <label>{ui("目标与验收标准")}<textarea rows={4} maxLength={30000} value={description} onChange={e => setDescription(e.target.value)}/></label>
        <div>
          <h2>{ui("任务步骤")}</h2>
          <p className="wf-muted">{ui("勾选的步骤将成为子任务，后一步依赖前一步。确认后只在本机画布上创建待办。")}</p>
        </div>
        <ol className="wf-plan-steps">{steps.map((step, index) => <li key={step.id}>
          <label className="wf-plan-toggle">
            <input type="checkbox" checked={step.included} onChange={e => updateStep(step.id, {included: e.target.checked})}
              aria-label={ui("加入步骤 ") + (index + 1)}/>
            {ui("步骤")} {index + 1}{step.optional && <small>{ui("原包可选")}</small>}
            {!step.included && <span>{step.title}</span>}
          </label>
          {step.included && <div className="wf-plan-step-fields">
            <label>{ui("步骤名称")}<input aria-label={ui("步骤 ") + (index + 1) + ui(" 名称")} required maxLength={240}
              value={step.title} onChange={e => updateStep(step.id, {title: e.target.value})}/></label>
            <label>{ui("步骤说明")}<textarea aria-label={ui("步骤 ") + (index + 1) + ui(" 说明")} rows={3} maxLength={30000}
              value={step.description} onChange={e => updateStep(step.id, {description: e.target.value})}/></label>
          </div>}
        </li>)}</ol>
        {!included.length && <p className="wf-muted" role="status">{ui("请至少选择一个步骤。")}</p>}
        {error && <p className="notice amber" role="alert">{error}</p>}
        <div className="wf-toolbar">
          <button type="submit" className="button primary" disabled={!canCreate}><GitBranch size={15}/>
            {saving ? ui("正在创建…") : ui("确认创建任务（") + included.length + ui(" 个步骤）")}
          </button>
          <button type="button" className="button secondary" onClick={cancel}>{ui("取消")}</button>
        </div>
      </div>
    </fieldset>
  </form>;
}
