import { editProjectResource, projectResourcesSchema, resourceSchema } from './project-resources';
import { monitorSchema, profileSchema, trackingLibrarySchema, validateTracking } from './tracking';
import { z } from 'zod';
import type { Operation, PlanItem, SiblingPosition, Task, TaskStatus, Workspace } from './types';
import { jobRefKey } from './types';
import { workflowRefSchema, type CatalogItem, type WorkflowRef } from './workflow-library';

export class TaskModelError extends Error {
  constructor(public code: 'invalid' | 'missing' | 'blocked' | 'cycle' | 'conflict', message: string) {
    super(message); this.name = 'TaskModelError';
  }
}
function fail(message: string, code: TaskModelError['code'] = 'invalid'): never { throw new TaskModelError(code, message); }
const idSchema = z.string().min(1).max(160).regex(/^[^\u0000-\u001f]+$/).refine(v => !['__proto__', 'constructor', 'prototype'].includes(v));
const titleSchema = z.string().trim().min(1).max(240);
const dateSchema = z.string().max(40).refine(v => /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v)));
const positionSchema = z.object({ x: z.number().finite().min(-1e6).max(1e6), y: z.number().finite().min(-1e6).max(1e6) }).strict();
const statusSchema = z.enum(['todo', 'running', 'done', 'failed']);
const computeNeed = z.enum(['unset', 'batch', 'vasp', 'direct']).optional();
const projectTaskTypeSchema = z.object({
  id: z.uuid(), projectId: idSchema, name: z.string().trim().min(1).max(80), workflow: workflowRefSchema.optional(),
}).strict();
const workflowPath = z.enum([
  'workflows/adsorption/workflow.yaml', 'workflows/go/workflow.yaml', 'workflows/neb/workflow.yaml',
  'workflows/frequency/workflow.yaml', 'workflows/dimer/workflow.yaml',
  'pipelines/cu100_co_adsorption_go.yaml', 'pipelines/cu100_ts_frequency_audit.yaml',
  'pipelines/frequency_audit_only.yaml', 'pipelines/one_body_reference_go.yaml',
]);
const workflowSource = z.object({
  packageId: z.literal('dft-skill-platform'), version: z.literal('1.0.0'),
  path: workflowPath, requestFingerprint: z.string().regex(/^[0-9a-f]{16}$/),
}).strict().optional();
const taskSchema = z.object({ projectResources: projectResourcesSchema.optional(), computeNeed, id: idSchema, title: titleSchema, description: z.string().max(30000), parentId: idSchema.nullable(), status: statusSchema,
  position: positionSchema, collapsed: z.boolean(), notes: z.string().max(100000), workflowSource,
  librarySource: workflowRefSchema.optional(), tools: z.array(workflowRefSchema).max(32).optional(),
  projectTypeId: z.uuid().optional(), projectCreationFingerprint: z.string().regex(/^[0-9a-f]{16}$/).optional(),
  createdAt: dateSchema, updatedAt: dateSchema }).strict();
const planSchema = z.array(z.object({ id: idSchema, title: titleSchema, description: z.string().max(30000), dependsOn: z.array(idSchema).max(50) }).strict()).min(1).max(50);
const runSchema = z.object({ id: idSchema, taskId: idSchema, mode: z.enum(['plan', 'execute', 'draft']), source: z.enum(['MCP', 'API', 'DeepSeek', 'Kimi']).optional(), model: z.string().min(1).max(180).optional(), status: z.enum(['running', 'succeeded', 'failed', 'cancelled']),
  startedAt: dateSchema, finishedAt: dateSchema.optional(), output: z.string().max(2000000), error: z.string().max(30000).optional(),
  plan: planSchema.optional(), applied: z.boolean().optional(), directory: z.string().max(4096).optional(), exitCode: z.number().int().optional() }).strict();
const jobRef = { host: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/), jobId: idSchema,
  submittedAt: z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/).optional(), name: z.string().max(200).optional() };
const workspaceSchema = z.object({ schemaVersion: z.literal(1), revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), name: titleSchema,
  trackingTypes: z.array(profileSchema).max(100).optional(), jobMonitors: z.array(monitorSchema).max(10000).optional(),
  trackingLibrary: trackingLibrarySchema.optional(),
  projectTaskTypes: z.array(projectTaskTypeSchema).max(1000).optional(),
  jobLinks: z.array(z.object({ ...jobRef, taskId: idSchema }).strict()).max(10000).optional(),
  tasks: z.array(taskSchema).max(1000), dependencies: z.array(z.object({ id: idSchema, source: idSchema, target: idSchema }).strict()).max(5000),
  runs: z.array(runSchema).max(3000), updatedAt: dateSchema }).strict();
const patchSchema = z.object({ computeNeed, title: titleSchema.optional(), description: z.string().max(30000).optional(), notes: z.string().max(100000).optional(),
  status: statusSchema.optional(), collapsed: z.boolean().optional(), position: positionSchema.optional() }).strict();
const siblingPositionSchema = z.object({siblingId: idSchema, side: z.enum(['before', 'after'])}).strict().optional();
const operationSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('editProjectResource'), projectId: idSchema, action: z.enum(['add','remove']), resource: resourceSchema }).strict(),
  z.object({ type: z.literal('linkJob'), ...jobRef, taskId: idSchema.nullable() }).strict(),
  z.object({ type: z.literal('addTask'), id: z.uuid().optional(), title: titleSchema, description: z.string().max(30000).optional(), parentId: idSchema.nullable().optional(), relativeTo: siblingPositionSchema }).strict(),
  z.object({ type: z.literal('saveProjectTaskType'), definition: projectTaskTypeSchema, expected: projectTaskTypeSchema.nullable().optional() }).strict(),
  z.object({ type: z.literal('deleteProjectTaskType'), projectId: idSchema, id: z.uuid() }).strict(),
  z.object({ type: z.literal('classifyProjectTask'), taskId: idSchema, typeId: z.uuid().nullable() }).strict(),
  z.object({ type: z.literal('createProjectTask'), id: z.uuid(), projectId: idSchema, typeId: z.uuid().nullable(), title: titleSchema, description: z.string().max(30000).optional(), expectedWorkflow: workflowRefSchema.nullable().optional(), relativeTo: siblingPositionSchema }).strict(),
  z.object({ type: z.literal('moveTask'), id: idSchema, parentId: idSchema.nullable(), relativeTo: siblingPositionSchema }).strict(),
  z.object({ type: z.literal('addWorkflowPlan'), rootId: z.uuid(), parentId: idSchema.nullable().optional(),
    title: titleSchema, description: z.string().max(30000), sourcePath: workflowPath, steps: planSchema }).strict(),
  z.object({ type: z.literal('updateTask'), id: idSchema, patch: patchSchema }).strict(),
  z.object({ type: z.literal('deleteTask'), id: idSchema }).strict(),
  z.object({ type: z.literal('addDependency'), source: idSchema, target: idSchema }).strict(),
  z.object({ type: z.literal('removeDependency'), id: idSchema }).strict(),
  z.object({ type: z.literal('applyPlan'), runId: idSchema }).strict(),
  z.object({ type: z.literal('layout'), positions: z.array(z.object({ id: idSchema, x: z.number().finite().min(-1e6).max(1e6), y: z.number().finite().min(-1e6).max(1e6) }).strict()).max(1000) }).strict(),
  z.object({ type: z.literal('renameWorkspace'), name: titleSchema }).strict(),
]);
const parse = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const result = schema.safeParse(value);
  if (!result.success) fail(`数据格式无效：${result.error.issues.slice(0, 2).map(i => `${i.path.join('.')} ${i.message}`).join('；')}`);
  return result.data;
};
const now = () => new Date().toISOString();
const newId = () => crypto.randomUUID();
function lookup(w: Workspace, id: string): Task { return w.tasks.find(t => t.id === id) ?? fail('任务不存在。', 'missing'); }
function children(w: Workspace, id: string) { return w.tasks.filter(t => t.parentId === id); }
export function ancestors(w: Workspace, id: string): string[] {
  const ids: string[] = [], visited = new Set<string>();
  const indexed = new Map(w.tasks.map(t => [t.id, t]));
  let task = indexed.get(id) ?? fail('任务不存在。', 'missing');
  while (task.parentId !== null) {
    if (visited.has(task.parentId)) fail('任务拆分关系形成了循环。', 'cycle');
    visited.add(task.parentId); ids.push(task.parentId); task = indexed.get(task.parentId) ?? fail('任务不存在。', 'missing');
  }
  return ids;
}

/** Descendant IDs, excluding the task itself. */
export function descendants(w: Workspace, id: string): string[] {
  lookup(w, id);
  const result: string[] = [], seen = new Set<string>([id]), queue = [id];
  for (let i = 0; i < queue.length; i++) {
    for (const task of children(w, queue[i])) {
      if (seen.has(task.id)) fail('任务拆分关系形成了循环。', 'cycle');
      seen.add(task.id); queue.push(task.id); result.push(task.id);
    }
  }
  return result;
}

function statuses(w: Workspace): Map<string, TaskStatus> {
  const results = new Map<string, TaskStatus>();
  const childMap = new Map<string, Task[]>();
  for (const task of w.tasks) if (task.parentId !== null) {
    const group = childMap.get(task.parentId) ?? []; group.push(task); childMap.set(task.parentId, group);
  }
  // Iterative postorder supports arbitrarily deep valid task trees within the node limit.
  const queue = w.tasks.map(t => ({ task: t, exit: false }));
  let visits = 0;
  while (queue.length) {
    if (++visits > Math.max(1, w.tasks.length * w.tasks.length * 3)) fail('任务层级无效。', 'cycle');
    const entry = queue.pop()!;
    if (results.has(entry.task.id)) continue;
    const group = childMap.get(entry.task.id) ?? [];
    if (!group.length) { results.set(entry.task.id, entry.task.status); continue; }
    if (!entry.exit) { queue.push({ ...entry, exit: true }); for (const child of group) if (!results.has(child.id)) queue.push({ task: child, exit: false }); continue; }
    const states = group.map(t => results.get(t.id)!);
    results.set(entry.task.id, states.every(s => s === 'done') ? 'done' : states.includes('failed') ? 'failed' : states.includes('running') ? 'running' : 'todo');
  }
  return results;
}
export function effectiveStatus(w: Workspace, id: string): TaskStatus { lookup(w, id); return statuses(w).get(id)!; }
export { statuses as taskStatuses };
export function blockingTasks(w: Workspace, id: string): Task[] {
  const targets = new Set([id, ...ancestors(w, id)]), states = statuses(w);
  const sources = new Set(w.dependencies.filter(d => targets.has(d.target) && states.get(d.source) !== 'done').map(d => d.source));
  return w.tasks.filter(t => sources.has(t.id));
}

function assertAcyclic(vertices: string[], edges: Array<[string, string]>) {
  const adj = new Map(vertices.map(v => [v, new Set<string>()])), indegree = new Map(vertices.map(v => [v, 0]));
  for (const [a, b] of edges) {
    if (!adj.has(a) || !adj.has(b)) fail('依赖引用了不存在的任务。');
    if (!adj.get(a)!.has(b)) { adj.get(a)!.add(b); indegree.set(b, indegree.get(b)! + 1); }
  }
  const queue = vertices.filter(v => indegree.get(v) === 0);
  for (let i = 0; i < queue.length; i++) for (const next of adj.get(queue[i])!) { indegree.set(next, indegree.get(next)! - 1); if (indegree.get(next) === 0) queue.push(next); }
  if (queue.length !== vertices.length) fail('该依赖会形成循环：任务不能互相等待。', 'cycle');
}
function validatePlan(plan: PlanItem[]) {
  const ids = new Set(plan.map(p => p.id));
  if (ids.size !== plan.length) fail('拆解建议包含重复的任务编号。');
  for (const item of plan) {
    if (new Set(item.dependsOn).size !== item.dependsOn.length) fail('拆解建议包含重复依赖。');
    if (item.dependsOn.some(id => !ids.has(id))) fail('拆解建议引用了不存在的子任务。');
  }
  assertAcyclic([...ids], plan.flatMap(item => item.dependsOn.map(source => [source, item.id] as [string, string])));
}
function taskEventEdges(w: Workspace): Array<[string, string]> {
  const edges: Array<[string, string]> = w.tasks.map(t => [`start:${t.id}`, `finish:${t.id}`]);
  for (const t of w.tasks) if (t.parentId) {
    edges.push([`start:${t.parentId}`, `start:${t.id}`], [`finish:${t.id}`, `finish:${t.parentId}`]);
  }
  for (const d of w.dependencies) edges.push([`finish:${d.source}`, `start:${d.target}`]);
  return edges;
}

export function prerequisiteCandidates(w: Workspace, targetId: string): Task[] {
  const outgoing = new Map<string, string[]>();
  for (const [before, after] of taskEventEdges(w)) {
    const next = outgoing.get(before);
    if (next) next.push(after); else outgoing.set(before, [after]);
  }
  // Adding source.finish → target.start would close a cycle if target.start already reaches source.finish.
  const queue = [`start:${targetId}`], reached = new Set(queue);
  for (let i = 0; i < queue.length; i++) {
    for (const next of outgoing.get(queue[i]) ?? []) if (!reached.has(next)) {
      reached.add(next); queue.push(next);
    }
  }
  const targetPath = new Set([targetId, ...ancestors(w, targetId)]);
  const existing = new Set(w.dependencies.filter(d => targetPath.has(d.target)).map(d => d.source));
  const subtree = new Set([targetId, ...descendants(w, targetId)]);
  const parents = new Set(w.tasks.map(t => t.parentId));
  const hasStartedLeaf = w.tasks.some(t => subtree.has(t.id) && !parents.has(t.id) && (t.status === 'done' || t.status === 'running'));
  const states = hasStartedLeaf ? statuses(w) : null;
  return w.tasks.filter(t => !reached.has(`finish:${t.id}`) && !existing.has(t.id) && (!states || states.get(t.id) === 'done'));
}

function validateGraph(w: Workspace) {
  const ids = new Set(w.tasks.map(t => t.id));
  if (ids.size !== w.tasks.length) fail('任务编号重复。');
  if (w.tasks.some(task => task.parentId && task.projectResources)) fail('课题的存储和算力绑定在总任务上；请先移除绑定，再将课题移入其他任务。');
  const linkedJobs = new Set<string>();
  for (const link of w.jobLinks ?? []) {
    if (!ids.has(link.taskId)) fail('作业关联的画布任务不存在。');
    const key = jobRefKey(link);
    if (linkedJobs.has(key)) fail('同一作业有重复的任务关联。');
    linkedJobs.add(key);
  }
  for (const task of w.tasks) if (task.parentId !== null && !ids.has(task.parentId)) fail('任务的父任务不存在。');
  assertAcyclic([...ids], w.tasks.filter(t => t.parentId !== null).map(t => [t.parentId!, t.id]));
  const dependencyIds = new Set<string>(), pairs = new Set<string>();
  const events = w.tasks.flatMap(t => [`start:${t.id}`, `finish:${t.id}`]);
  for (const dep of w.dependencies) {
    if (!ids.has(dep.source) || !ids.has(dep.target)) fail('依赖引用了不存在的任务。');
    const pair = JSON.stringify([dep.source, dep.target]);
    if (dependencyIds.has(dep.id) || pairs.has(pair)) fail('任务依赖重复。');
    dependencyIds.add(dep.id); pairs.add(pair);
    if (dep.source === dep.target) fail('任务不能依赖自己。', 'cycle');
    if (ancestors(w, dep.source).includes(dep.target) || ancestors(w, dep.target).includes(dep.source)) fail('父任务与子任务已经通过拆分关联，不能再互设依赖。', 'cycle');
  }
  assertAcyclic(events, taskEventEdges(w));
  const states = statuses(w);
  const parents = new Set(w.tasks.map(t => t.parentId).filter((id): id is string => id !== null));
  for (const task of w.tasks) if (!parents.has(task.id) && (task.status === 'running' || task.status === 'done')) {
    const targets = new Set([task.id, ...ancestors(w, task.id)]);
    const unfinished = new Set(w.dependencies.filter(d => targets.has(d.target) && states.get(d.source) !== 'done').map(d => d.source));
    const blockers = w.tasks.filter(t => unfinished.has(t.id));
    if (blockers.length) fail(`“${task.title}”的前置任务尚未完成：${blockers.map(t => t.title).join('、')}。请先处理依赖。`, 'blocked');
  }
  const runIds = new Set<string>();
  for (const run of w.runs) {
    if (runIds.has(run.id)) fail('执行记录编号重复。');
    runIds.add(run.id);
    if (!ids.has(run.taskId)) fail('执行记录所属任务不存在。');
    if (run.plan) { if (run.mode !== 'plan') fail('仅拆解记录可以包含任务建议。'); validatePlan(run.plan); }
    if (run.applied && (run.mode !== 'plan' || run.status !== 'succeeded' || !run.plan)) fail('已采纳的拆解记录无效。');
  }
}
export function validateWorkspace(value: unknown): Workspace {
  const w = parse(workspaceSchema, value) as Workspace;
  validateGraph(w);
  const projects = new Set(w.tasks.filter(task => task.parentId === null).map(task => task.id));
  const types = w.projectTaskTypes ?? [];
  const byId = new Map(types.map(type => [type.id,type]));
  if (byId.size !== types.length) fail('课题任务类型的编号重复。');
  const names = new Set<string>();
  for (const type of types) {
    if (!projects.has(type.projectId)) fail('任务类型的所属课题不存在。');
    const key = JSON.stringify([type.projectId, type.name.toLowerCase()]);
    if (names.has(key)) fail('同一课题下的类型名称不能重复。');
    names.add(key);
  }
  for (const task of w.tasks) if (task.projectTypeId && byId.get(task.projectTypeId)?.projectId !== task.parentId)
    fail('该任务类型不属于这项任务的课题。');
  validateTracking(w);
  return w;
}
function makeTask(title: string, description: string, parentId: string | null, position: Task['position'], id: string = newId()): Task {
  const date = now();
  return { id, title, description, parentId, status: 'todo', position, collapsed: false, notes: '', createdAt: date, updatedAt: date };
}
function ensureDecomposable(w: Workspace, id: string) {
  const task = lookup(w, id);
  if (task.status === 'running' || w.runs.some(r => r.taskId === id && r.status === 'running')) fail('任务正在执行，请等待执行结束后再拆分。', 'conflict');
  if (task.status === 'done' && !children(w, id).length) fail('已完成任务不能直接追加子任务；请先将它恢复为待办。', 'conflict');
}
function insertAmongSiblings(w: Workspace, task: Task, relativeTo?: SiblingPosition) {
  if (!relativeTo) { w.tasks.push(task); return; }
  const sibling = lookup(w, relativeTo.siblingId);
  if (sibling.parentId !== task.parentId) fail('插入位置已不在目标层级，请重新选择同级任务。', 'conflict');
  const offset = relativeTo.side === 'after' ? 1 : 0;
  w.tasks.splice(w.tasks.indexOf(sibling) + offset, 0, task);
}
function protectActiveTasks(w: Workspace, affected: Set<string>, scriptTaskIds: ReadonlySet<string>) {
  if (w.tasks.some(t => affected.has(t.id) && (t.status === 'running' || scriptTaskIds.has(t.id)))
      || w.runs.some(r => r.status === 'running' && affected.has(r.taskId)))
    fail('所选任务、子任务或受影响的上级仍在运行，请先等待或取消后再整理。', 'conflict');
}
function checkRunningPrerequisites(before: Workspace, after: Workspace, scriptTaskIds: ReadonlySet<string>) {
  for (const id of scriptTaskIds) {
    const previous = new Set(blockingTasks(before, id).map(task => task.id));
    if (blockingTasks(after, id).some(task => !previous.has(task.id)))
      fail('此更改会使正在运行的方案脚本增加未完成的前置任务。', 'conflict');
  }
}
const rowSpacing = 210;
const adjacentColumn = (x: number) => x + 360 <= 1e6 ? x + 360 : x - 360;

function nextTaskPosition(w: Workspace, parent: Task | null): Task['position'] {
  const x = parent ? adjacentColumn(parent.position.x) : 80;
  const siblings = w.tasks.filter(t => t.parentId === (parent?.id ?? null));
  const preferredY = siblings.length
    ? Math.min(1e6, Math.max(...siblings.map(t => t.position.y)) + rowSpacing)
    : parent?.position.y ?? 80;
  // A free column can intersect manually positioned cards from other branches.
  const occupied = w.tasks.filter(t => Math.abs(t.position.x - x) < 280)
    .map(t => t.position.y).sort((a, b) => a - b);
  let y = preferredY;
  for (const other of occupied) {
    if (other >= y + rowSpacing) break;
    y = Math.max(y, other + rowSpacing);
  }
  if (y > 1e6) {
    y = preferredY;
    for (const other of occupied.reverse()) {
      if (other <= y - rowSpacing) break;
      y = Math.min(y, other - rowSpacing);
    }
  }
  return { x, y };
}

function appendPlan(w: Workspace, parent: Task, plan: PlanItem[], rows?: number[], tools?: WorkflowRef[][]) {
  validatePlan(plan);
  const mapped = new Map<string, string>();
  for (const [index, item] of plan.entries()) {
    const position = rows ? { x: adjacentColumn(parent.position.x), y: rows[index] } : nextTaskPosition(w, parent);
    const child = makeTask(item.title, item.description, parent.id, position);
    if (tools?.[index]?.length) child.tools = tools[index];
    w.tasks.push(child);
    mapped.set(item.id, child.id);
  }
  for (const item of plan) {
    for (const source of item.dependsOn)
      w.dependencies.push({ id: newId(), source: mapped.get(source)!, target: mapped.get(item.id)! });
  }
  parent.collapsed = false; parent.status = 'todo'; parent.updatedAt = now();
}

function freeRows(tasks: Task[], rowCount: number) {
  const occupied = tasks.map(t => t.position.y).sort((a, b) => a - b);
  const height = (rowCount - 1) * rowSpacing;
  const bottom = occupied.length ? occupied[occupied.length - 1] + rowSpacing : 80;
  let y = bottom + height <= 1e6 ? bottom : 80;
  let index = 0;
  const rows: number[] = [];
  while (rows.length < rowCount) {
    while (index < occupied.length && occupied[index] < y + rowSpacing) {
      y = Math.max(y, occupied[index] + rowSpacing);
      index++;
    }
    rows.push(y);
    y += rowSpacing;
  }
  return rows;
}

function workflowFingerprint(op: Extract<Operation, { type: 'addWorkflowPlan' }>) {
  // Compare a retried creation with the accepted input even after the user edits the resulting tasks.
  const canonical = JSON.stringify([op.parentId ?? null, op.sourcePath, op.title, op.description,
    op.steps.map(step => [step.id, step.title, step.description, step.dependsOn])]);
  return fingerprint(canonical);
}
function fingerprint(canonical: string) {
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < canonical.length; i++)
    hash = BigInt.asUintN(64, (hash ^ BigInt(canonical.charCodeAt(i))) * 0x100000001b3n);
  return hash.toString(16).padStart(16, '0');
}
type CreateProjectTask = Extract<Operation, {type:'createProjectTask'}>;
function projectFingerprint(op: CreateProjectTask) {
  const preview = op.expectedWorkflow === undefined ? 'unspecified' : op.expectedWorkflow;
  const values: unknown[] = [op.projectId, op.typeId, op.title, op.description ?? '', preview];
  if (op.relativeTo) values.push([op.relativeTo.siblingId,op.relativeTo.side]);
  return fingerprint(JSON.stringify(values));
}
export function isProjectTaskReplay(workspace: Workspace, op: CreateProjectTask) {
  return workspace.tasks.some(task => task.id === op.id && task.projectCreationFingerprint === projectFingerprint(op));
}

function copyWorkflowSteps(w: Workspace, branch: Task, entry: CatalogItem, rows: number[]) {
  const criteria = entry.checks.length ? '\n\n验收方法\n' + entry.checks.map((s,i) => (i+1) + '. ' + s).join('\n') : '';
  const guide = entry.purpose + criteria;
  branch.description = [branch.description, guide].filter(Boolean).join('\n\n');
  if (branch.description.length > 30000) fail('工作流说明和任务目标合计超过任务说明长度，请缩短后再套用。');
  branch.librarySource = {entryId:entry.id,version:entry.version,title:entry.title};
  const plan = entry.steps.map((step, i) => ({
    id:String(i), title:step.split('\n')[0].trim().slice(0, 240), description:step,
    dependsOn:i ? [String(i - 1)] : [],
  }));
  appendPlan(w, branch, plan, rows, entry.stepTools);
}
/** The server supplies an immutable library version. The resulting tasks belong only to this project. */
export function instantiateWorkflow(workspace: Workspace, parentId: string, rootId: string, entry: CatalogItem, activeScriptTasks: ReadonlySet<string> = new Set()): Workspace {
  if (entry.kind !== 'workflow' || !entry.steps.length) fail('请选取至少含一个步骤的工作流。');
  const w = validateWorkspace(workspace);
  const parent = lookup(w, parentId);
  const existing = w.tasks.find(task => task.id === rootId);
  if (existing) {
    if (existing.parentId === parentId && existing.librarySource?.entryId === entry.id && existing.librarySource.version === entry.version)
      return workspace;
    fail('这个请求已被其他任务使用，请重新选择工作流。', 'conflict');
  }
  if (w.runs.some(run => run.status === 'running')) fail('请等待当前助手运行结束，再添加工作流任务。', 'conflict');
  ensureDecomposable(w, parentId);
  protectActiveTasks(w, new Set([parentId, ...ancestors(w,parentId)]), activeScriptTasks);
  const rows = freeRows(w.tasks, entry.steps.length);
  const branch = makeTask(entry.title, '', parentId, {x:adjacentColumn(parent.position.x),y:rows[0]}, rootId);
  w.tasks.push(branch);
  copyWorkflowSteps(w, branch, entry, rows);
  parent.collapsed = false; parent.status = 'todo'; parent.updatedAt = now();
  w.revision++; w.updatedAt = now();
  const result = validateWorkspace(w);
  checkRunningPrerequisites(workspace,result,activeScriptTasks);
  return result;
}
export function parseOperation(value: unknown): Operation {
  return parse(operationSchema, value) as Operation;
}
function projectRoot(w: Workspace, id: string) {
  const task = lookup(w,id);
  if (task.parentId !== null) fail('请选择任务树中的课题总任务。');
  return task;
}
function projectType(w: Workspace, projectId: string, typeId: string) {
  return w.projectTaskTypes?.find(type => type.id === typeId && type.projectId === projectId)
    ?? fail('所选类型不属于当前课题，请重新选择。');
}
function requirePinnedWorkflow(ref: WorkflowRef, entry?: CatalogItem): CatalogItem {
  if (!entry || ref.entryId !== entry.id || ref.version !== entry.version || ref.title !== entry.title || entry.kind !== 'workflow' || !entry.steps.length)
    fail('所选工作流版本已无法读取或没有可用的步骤，请重新选择。');
  return entry;
}
export function mutateWorkspace(workspace: Workspace, operation: Operation, activeScriptTasks: ReadonlySet<string> = new Set(), template?: CatalogItem): Workspace {
  const op = parseOperation(operation);
  const w = validateWorkspace(workspace);
  switch (op.type) {
    case 'saveProjectTaskType': {
      const definition = op.definition;
      projectRoot(w, definition.projectId);
      const types = w.projectTaskTypes ??= [];
      const index = types.findIndex(type => type.id === definition.id);
      if (index >= 0 && types[index].projectId !== definition.projectId) fail('这个类型编号已经属于其他课题。','conflict');
      if (op.expected !== undefined && JSON.stringify(op.expected) !== JSON.stringify(types[index] ?? null))
        fail('此任务类型已被修改，请重新打开编辑器。','conflict');
      if (definition.workflow) requirePinnedWorkflow(definition.workflow,template);
      if (index >= 0) types[index] = definition;
      else types.push(definition);
      break;
    }
    case 'deleteProjectTaskType': {
      projectType(w,op.projectId,op.id);
      w.projectTaskTypes = w.projectTaskTypes!.filter(type => type.id !== op.id);
      for (const task of w.tasks) if (task.projectTypeId === op.id) {
        delete task.projectTypeId; task.updatedAt = now();
      }
      break;
    }
    case 'classifyProjectTask': {
      const task = lookup(w,op.taskId);
      if (task.parentId === null) fail('请选择课题下的具体任务。');
      projectRoot(w,task.parentId);
      if (op.typeId) task.projectTypeId = projectType(w,task.parentId,op.typeId).id;
      else delete task.projectTypeId;
      task.updatedAt = now();
      break;
    }
    case 'createProjectTask': {
      if (isProjectTaskReplay(w,op)) return workspace;
      if (w.tasks.some(task => task.id === op.id)) fail('这个编号已用于另一项任务。','conflict');
      const parent = projectRoot(w,op.projectId);
      const type = op.typeId ? projectType(w,parent.id,op.typeId) : undefined;
      if (op.expectedWorkflow !== undefined && JSON.stringify(op.expectedWorkflow) !== JSON.stringify(type?.workflow ?? null))
        fail('此任务类型的工作流版本已变更，请核对后再创建。','conflict');
      const entry = type?.workflow && requirePinnedWorkflow(type.workflow,template);
      ensureDecomposable(w,parent.id);
      protectActiveTasks(w,new Set([parent.id]),activeScriptTasks);
      const rows = entry ? freeRows(w.tasks, entry.steps.length) : [];
      const position = entry ? {x:adjacentColumn(parent.position.x),y:rows[0]} : nextTaskPosition(w,parent);
      const task = makeTask(op.title,op.description ?? '',parent.id,position,op.id);
      task.projectCreationFingerprint = projectFingerprint(op);
      if (type) task.projectTypeId = type.id;
      insertAmongSiblings(w,task,op.relativeTo);
      if (entry) copyWorkflowSteps(w,task,entry,rows);
      parent.collapsed = false; parent.status = 'todo'; parent.updatedAt = now();
      break;
    }
    case 'editProjectResource': {
      const project = lookup(w,op.projectId);
      if (project.parentId) fail('请选择课题的总任务。');
      const next = editProjectResource(project.projectResources,op.resource,op.action);
      if (!next.hosts.length && !next.directories.length) delete project.projectResources;
      else project.projectResources = next;
      project.updatedAt = now();
      break;
    }
    case 'linkJob': {
      if (op.taskId !== null) lookup(w, op.taskId);
      const key = jobRefKey(op);
      const links = (w.jobLinks ?? []).filter(link => jobRefKey(link) !== key);
      if (op.taskId !== null) links.push({ host: op.host, jobId: op.jobId, submittedAt: op.submittedAt, taskId: op.taskId, name: op.name });
      w.jobLinks = links;
      break;
    }
    case 'addTask': {
      const parent = op.parentId ? lookup(w, op.parentId) : null;
      const existing = op.id && w.tasks.find(t => t.id === op.id);
      if (existing) {
        if (existing.parentId === (parent?.id ?? null) && existing.title === op.title && existing.description === (op.description ?? '')) return workspace;
        fail('这个编号已有任务，请重新创建。', 'conflict');
      }
      if (parent) {
        ensureDecomposable(w, parent.id);
        protectActiveTasks(w, new Set([parent.id, ...ancestors(w, parent.id)]), activeScriptTasks);
      }
      const task = makeTask(op.title, op.description ?? '', parent?.id ?? null, nextTaskPosition(w, parent), op.id);
      insertAmongSiblings(w, task, op.relativeTo);
      if (parent) { parent.collapsed = false; parent.status = 'todo'; parent.updatedAt = now(); }
      break;
    }
    case 'moveTask': {
      const task = lookup(w, op.id);
      const parent = op.parentId ? lookup(w, op.parentId) : null;
      const branch = new Set([task.id, ...descendants(w, task.id)]);
      if (parent && task.parentId === null && w.projectTaskTypes?.some(type => type.projectId === task.id))
        fail('此课题已配置任务类型。可以移动其中的具体任务，或清理任务类型后再移动整个课题。','conflict');
      if (parent && branch.has(parent.id)) fail('不能将任务移到自己或自己的子任务下。', 'cycle');
      if (op.relativeTo?.siblingId === task.id) fail('请选择另一个同级任务作为插入位置。');
      const affected = new Set([...branch, ...ancestors(w, task.id)]);
      if (parent) {
        affected.add(parent.id);
        for (const id of ancestors(w, parent.id)) affected.add(id);
        if (task.parentId !== parent.id) ensureDecomposable(w, parent.id);
      }
      protectActiveTasks(w, affected, activeScriptTasks);
      const previousParent = task.parentId;
      const oldPeers = w.tasks.filter(t => t.parentId === previousParent);
      w.tasks.splice(w.tasks.indexOf(task), 1);
      task.parentId = op.parentId;
      if (previousParent !== task.parentId) delete task.projectTypeId;
      insertAmongSiblings(w, task, op.relativeTo);
      if (previousParent === task.parentId && w.tasks.filter(t => t.parentId === previousParent).every((t,i) => t === oldPeers[i])) return workspace;
      task.updatedAt = now();
      if (parent && previousParent !== parent.id) { parent.collapsed = false; parent.status = 'todo'; parent.updatedAt = now(); }
      break;
    }
    case 'addWorkflowPlan': {
      const requestFingerprint = workflowFingerprint(op);
      const existing = w.tasks.find(t => t.id === op.rootId);
      if (existing) {
        if (existing.workflowSource?.path === op.sourcePath && existing.workflowSource.requestFingerprint === requestFingerprint)
          return workspace;
        fail('此任务编号已被另一项创建操作使用，请重新打开预览。', 'conflict');
      }
      const parent = op.parentId ? lookup(w, op.parentId) : null;
      if (parent) ensureDecomposable(w, parent.id);
      const rows = freeRows(w.tasks, op.steps.length);
      const root = makeTask(op.title, op.description, parent?.id ?? null, {
        x: parent ? adjacentColumn(parent.position.x) : 80, y: rows[0],
      }, op.rootId);
      root.workflowSource = { packageId: 'dft-skill-platform', version: '1.0.0', path: op.sourcePath, requestFingerprint };
      w.tasks.push(root);
      appendPlan(w, root, op.steps, rows);
      if (parent) { parent.collapsed = false; parent.status = 'todo'; parent.updatedAt = now(); }
      break;
    }
    case 'updateTask': {
      const task = lookup(w, op.id);
      if (op.patch.status !== undefined) {
        if (children(w, task.id).length) fail('父任务状态由子任务自动汇总，请修改具体子任务的状态。');
        if (w.runs.some(r => r.taskId === task.id && r.status === 'running')) fail('任务有正在运行的 Codex 记录，请等待完成或先取消执行。', 'conflict');
      }
      Object.assign(task, op.patch, { updatedAt: now() }); break;
    }
    case 'deleteTask': {
      const remove = new Set([op.id, ...descendants(w, op.id)]);
      protectActiveTasks(w, new Set([...remove, ...ancestors(w, op.id)]), activeScriptTasks);
      w.tasks = w.tasks.filter(t => !remove.has(t.id));
      if (w.projectTaskTypes) w.projectTaskTypes = w.projectTaskTypes.filter(type => !remove.has(type.projectId));
      if (w.jobLinks) w.jobLinks = w.jobLinks.filter(link => !remove.has(link.taskId));
      w.dependencies = w.dependencies.filter(d => !remove.has(d.source) && !remove.has(d.target));
      w.runs = w.runs.filter(r => !remove.has(r.taskId)); break;
    }
    case 'addDependency': {
      lookup(w, op.source); lookup(w, op.target);
      if (w.dependencies.some(d => d.source === op.source && d.target === op.target)) return workspace;
      w.dependencies.push({ id: newId(), source: op.source, target: op.target }); break;
    }
    case 'removeDependency': {
      if (!w.dependencies.some(d => d.id === op.id)) fail('依赖关系不存在。', 'missing');
      w.dependencies = w.dependencies.filter(d => d.id !== op.id); break;
    }
    case 'applyPlan': {
      const run = w.runs.find(r => r.id === op.runId) ?? fail('拆解记录不存在。', 'missing');
      if (run.applied) return workspace;
      if (run.mode !== 'plan' || run.status !== 'succeeded' || !run.plan?.length) fail('这条记录没有可采纳的拆解建议。');
      const parent = lookup(w, run.taskId);
      ensureDecomposable(w, parent.id);
      if (children(w, parent.id).length) fail('任务已被拆分，请为现有子任务继续拆解，或重新选择一个未拆分任务。', 'conflict');
      appendPlan(w, parent, run.plan);
      run.applied = true; break;
    }
    case 'layout': {
      const seen = new Set<string>();
      for (const pos of op.positions) { if (seen.has(pos.id)) fail('布局包含重复任务。'); seen.add(pos.id); const task = lookup(w, pos.id); task.position = { x: pos.x, y: pos.y }; task.updatedAt = now(); }
      break;
    }
    case 'renameWorkspace': w.name = op.name; break;
  }
  w.revision++; w.updatedAt = now();
  const result = validateWorkspace(w);
  if (op.type === 'addTask' || op.type === 'createProjectTask' || op.type === 'moveTask' || op.type === 'deleteTask') {
    checkRunningPrerequisites(workspace,result,activeScriptTasks);
  }
  return result;
}

/** Editable task scaffold only: no job, result or completed calculation is fabricated. */
export function createInitialWorkspace(): Workspace {
  const root = makeTask('研究 Cu 表面反应路径', '从初态和终态准备开始，逐步建立可追溯的 NEB 研究流程。所有节点均为待办计划。', null, { x: 80, y: 240 });
  const prep = makeTask('准备初态与终态', '准备结构，分别完成优化和检查，再进入路径构建。', root.id, { x: 430, y: 80 });
  const initial = makeTask('优化初态结构', '记录结构来源、参数版本与能量／力的收敛证据。', prep.id, { x: 780, y: 0 });
  const final = makeTask('优化终态结构', '保持元素顺序与原子映射一致，检查终态几何。', prep.id, { x: 780, y: 200 });
  const interpolate = makeTask('构建 NEB 初始路径', '在两个端点完成后检查原子映射并生成中间图像。', root.id, { x: 1130, y: 100 });
  const neb = makeTask('执行 NEB 计算', '关联输入文件、超算目录和作业记录。此原型的 Codex 执行只在本地工作目录进行。', root.id, { x: 1480, y: 100 });
  const analysis = makeTask('检查收敛与能垒', '分别检查程序结束、能量和力的收敛，保留每张图像的数据来源。', root.id, { x: 1830, y: 100 });
  const report = makeTask('整理结果与研究记录', '汇总能垒、计算设置、未决问题与原始文件位置。', root.id, { x: 2180, y: 100 });
  return validateWorkspace({ schemaVersion: 1, revision: 1, name: '表面反应路径研究', tasks: [root, prep, initial, final, interpolate, neb, analysis, report],
    dependencies: [[prep.id, interpolate.id], [interpolate.id, neb.id], [neb.id, analysis.id], [analysis.id, report.id]].map(([source, target]) => ({ id: newId(), source, target })), runs: [], updatedAt: now() });
}
