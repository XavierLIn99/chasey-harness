import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { PlanCatalog, PlanRef, PlanTask, ScriptDraft, ScriptVersion } from '../src/tasks/execution-plans.js';
import { builtinExecutionPlan } from './builtin-execution-plan.js';

export class ExecutionPlanConflictError extends Error {}

const id = z.string().uuid();
const positive = z.number().int().positive();
const taskId = z.string().min(1).max(1024);
const ids = z.array(taskId).max(100).refine(v => new Set(v).size === v.length, '任务列表包含重复项。');
const scope = z.enum(['general', 'special']);
const ref = z.object({ planId: id, version: positive }).strict();
const source = z.object({ entryId: id, version: positive }).strict();
const task = z.object({ id: taskId, title: z.string() }).strict();
const content = z.object({
  title: z.string().trim().min(1, '请输入方案名称。').max(160),
  description: z.string().max(8000),
  filename: z.string().max(120).regex(/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*$/u, '请输入单个脚本文件名。'),
  runner: z.enum(['python', 'bash']),
  script: z.string().refine(s => s.trim().length > 0 && !s.includes('\0') && Buffer.byteLength(s) <= 256 * 1024
    && Buffer.from(s).toString('utf8') === s, '脚本必须是非空的 UTF-8 文本，最多 256 KiB。'),
  note: z.string().max(4000),
});
const draftSchema = content.extend({ basisTaskIds: ids }).strict();
const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), scope, draft: draftSchema, source: source.optional(), requestId: id.optional() }).strict(),
  z.object({ action: z.literal('revise'), planId: id, expectedVersion: positive, draft: draftSchema }).strict(),
  z.object({ action: z.literal('fork'), from: ref, draft: draftSchema, requestId: id.optional() }).strict(),
  z.object({ action: z.literal('promote'), from: ref }).strict(),
  z.object({ action: z.literal('assign'), ref, taskIds: ids.refine(s => s.length > 0, '请至少选择一个任务。') }).strict(),
]);
const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
const versionSchema = content.extend({
  version: positive, createdAt: z.string().datetime(), sha256: z.string().regex(/^[a-f0-9]{64}$/), basisTasks: z.array(task),
}).strict().refine(v => v.sha256 === digest(v.script), '固定脚本与保存的校验值不一致。');
const newPlanSchema = z.object({
  id, scope, versions: z.tuple([versionSchema]), parent: ref.optional(), source: source.optional(),
}).strict();
const recordSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('new'), plan: newPlanSchema, requestHash: z.string().optional() }).strict(),
  z.object({ type: z.literal('version'), planId: id, revision: versionSchema }).strict(),
  z.object({ type: z.literal('assign'), ref, tasks: z.array(task) }).strict(),
]);
type Record = z.infer<typeof recordSchema>;
type Action = z.infer<typeof actionSchema>;

export function executionPlans(dataDir: string, getTasks: () => readonly PlanTask[]) {
  const directory = join(dataDir, 'execution-plans');
  const catalog: PlanCatalog = { plans: [], bindings: [] };
  const requests = new Map<string, string>();
  let committed = 0;
  let pending = Promise.resolve();
  function serial<T>(work: () => Promise<T>) {
    const next = pending.then(work);
    pending = next.then(() => {}, () => {});
    return next;
  }
  const path = (number: number) => join(directory, String(number).padStart(10, '0') + '.json');
  function planById(planId: string) {
    const plan = catalog.plans.find(p => p.id === planId);
    if (!plan) throw Error('找不到所选执行方案。');
    return plan;
  }
  function versionOf(target: PlanRef) {
    const version = planById(target.planId).versions[target.version - 1];
    if (!version || version.version !== target.version) throw Error('所选脚本版本不存在。');
    return version;
  }
  function apply(record: Record) {
    if (record.type === 'new') {
      if (record.plan.versions[0].version !== 1 || catalog.plans.some(p => p.id === record.plan.id)) throw Error('执行方案首版记录有冲突。');
      if (record.plan.parent) versionOf(record.plan.parent);
      catalog.plans.push(record.plan);
      if (record.requestHash) requests.set(record.plan.id, record.requestHash);
    } else if (record.type === 'version') {
      const plan = planById(record.planId);
      if (record.revision.version !== plan.versions.length + 1) throw Error('执行方案的修订记录有缺口。');
      plan.versions.push(record.revision);
    } else {
      versionOf(record.ref);
      const selected = new Set(record.tasks.map(t => t.id));
      catalog.bindings = catalog.bindings.filter(b => b.planId !== record.ref.planId || !selected.has(b.task.id));
      catalog.bindings.push(...record.tasks.map(task => ({ ...record.ref, task })));
    }
  }
  async function loadBuiltin() {
    if (catalog.plans.length) return;
    const seed = join(directory, 'builtin-v1.json');
    let raw: string;
    try { raw = await readFile(seed, 'utf8'); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      // Freeze even the bundled example on this machine so a later app update cannot silently alter a pinned v1.
      await writeOnce(seed, builtinExecutionPlan);
      raw = await readFile(seed, 'utf8');
    }
    const plan = newPlanSchema.parse(JSON.parse(raw));
    if (plan.id !== builtinExecutionPlan.id || plan.scope !== 'general') throw Error('内置通用方案的存档标识不匹配。');
    apply({ type: 'new', plan });
  }
  async function refresh() {
    await loadBuiltin();
    while (true) {
      let raw: string;
      try { raw = await readFile(path(committed + 1), 'utf8'); }
      catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; throw e; }
      apply(recordSchema.parse(JSON.parse(raw)));
      committed++;
    }
  }
  function snapshotTasks(selected: string[], basis: PlanTask[] = []): PlanTask[] {
    const current = new Map([...basis, ...getTasks()].map(t => [t.id, t]));
    return selected.map(id => {
      const t = current.get(id);
      if (!t) throw Error('选择的任务已经移除，请刷新后重试。');
      return { id, title: t.title };
    });
  }
  function materialize(draft: ScriptDraft, version: number, basis?: PlanTask[]): ScriptVersion {
    const { basisTaskIds, ...fields } = draft;
    return { ...fields, version, basisTasks: snapshotTasks(basisTaskIds, basis), sha256: digest(draft.script), createdAt: new Date().toISOString() };
  }
  function change(action: Action): Record | undefined {
    if (action.action === 'assign') {
      versionOf(action.ref);
      const tasks = snapshotTasks(action.taskIds);
      if (tasks.every(t => catalog.bindings.some(b => b.planId === action.ref.planId && b.version === action.ref.version && b.task.id === t.id))) return;
      return { type: 'assign', ref: action.ref, tasks };
    }
    if (action.action === 'revise') {
      const plan = planById(action.planId);
      if (plan.versions.length !== action.expectedVersion)
        throw new ExecutionPlanConflictError('方案已有新版本，请刷新后再修订。');
      const base = plan.versions[plan.versions.length - 1];
      return { type: 'version', planId: plan.id, revision: materialize(action.draft, base.version + 1, base.basisTasks) };
    }
    if (action.action === 'promote') {
      const parent = planById(action.from.planId);
      const original = versionOf(action.from);
      if (parent.scope !== 'special') throw Error('请选择需要收入通用库的特殊方案。');
      if (catalog.plans.some(p => p.scope === 'general' && p.parent?.planId === parent.id && p.parent.version === original.version)) return;
      const version = { ...original, version: 1, createdAt: new Date().toISOString() };
      return { type: 'new', plan: { id: randomUUID(), scope: 'general', parent: action.from, source: parent.source, versions: [version] } };
    }
    const planId = action.requestId ?? randomUUID();
    const requestHash = action.requestId ? digest(JSON.stringify(action)) : undefined;
    if (catalog.plans.some(p => p.id === planId)) {
      if (requestHash && requests.get(planId) === requestHash) return;
      throw new ExecutionPlanConflictError('这次保存的标识已用于另一份方案，请重新打开。');
    }
    if (action.action === 'fork') {
      const original = versionOf(action.from), parent = planById(action.from.planId);
      return { type: 'new', requestHash, plan: { id: planId, scope: 'special', parent: action.from, source: parent.source,
        versions: [materialize(action.draft, 1, original.basisTasks)] } };
    }
    return { type: 'new', requestHash, plan: { id: planId, scope: action.scope, source: action.source,
      versions: [materialize(action.draft, 1)] } };
  }
  async function writeOnce(destination: string, value: unknown) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temp = join(directory, '.' + randomUUID() + '.tmp');
    try {
      await writeFile(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      try { await link(temp, destination); }
      catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false; throw e; }
    } finally { await unlink(temp).catch(e => { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }); }
    return true;
  }
  async function publish(record: Record) {
    // An immutable event publishes the complete mutation; a concurrent writer never overwrites it.
    if (!await writeOnce(path(committed + 1), record)) return false;
    apply(record);
    committed++;
    return true;
  }
  return {
    state: () => serial(async () => { await refresh(); return structuredClone(catalog); }),
    resolve: (target: PlanRef) => serial(async () => { await refresh(); return structuredClone(versionOf(ref.parse(target))); }),
    mutate: (input: unknown) => serial(async () => {
      const action = actionSchema.parse(input);
      while (true) {
        await refresh();
        const record = change(action);
        if (!record || await publish(record)) return structuredClone(catalog);
      }
    }),
  };
}
