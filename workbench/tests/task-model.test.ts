// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { blockingTasks, createInitialWorkspace, descendants, effectiveStatus, mutateWorkspace, prerequisiteCandidates, validateWorkspace } from '../src/tasks/model';
import type { Operation, Task, Workspace } from '../src/tasks/types';

const date = '2026-11-06T00:00:00.000Z';
const task = (id: string, parentId: string | null = null): Task => ({ id, title: id, description: '', notes: '', parentId, status: 'todo', position: { x: 0, y: 0 }, collapsed: false, createdAt: date, updatedAt: date });
const workspace = (...tasks: Task[]): Workspace => ({ schemaVersion: 1, revision: 1, name: 'Test research', tasks, dependencies: [], runs: [], updatedAt: date });
const edge = (w: Workspace, source: string, target: string) => mutateWorkspace(w, { type: 'addDependency', source, target });
const status = (w: Workspace, id: string, value: Task['status']) => mutateWorkspace(w, { type: 'updateTask', id, patch: { status: value } });
const workflowPlan = (): Extract<Operation, {type: 'addWorkflowPlan'}> => ({
  type: 'addWorkflowPlan', rootId: crypto.randomUUID(), title: '结构优化', description: '确认当前体系',
  sourcePath: 'workflows/go/workflow.yaml', steps: [
    { id: 'prepare', title: '准备结构', description: '核对元素顺序', dependsOn: [] },
    { id: 'review', title: '验收结果', description: '检查收敛证据', dependsOn: ['prepare'] },
  ],
});

describe('flexible task graph and provenance model', () => {
  it('links jobs to nested tasks across hosts, preserves associations in backups and cleans up deleted subtrees', () => {
    let w = workspace(task('C1'), task('path', 'C1'), task('go', 'path'), task('C2'));
    const op = { type: 'linkJob' as const, host: 'alpha', jobId: '5', submittedAt: '2026-12-01T09:00:00', name: 'slab', taskId: 'go' };
    w = mutateWorkspace(w, op);
    w = mutateWorkspace(w, op);
    w = mutateWorkspace(w, { ...op, host: 'beta', taskId: 'C2' });
    w = mutateWorkspace(w, { ...op, submittedAt: '2026-12-02T09:00:00', taskId: 'C2' });
    expect(validateWorkspace(JSON.parse(JSON.stringify(w))).jobLinks).toHaveLength(3);
    expect(() => mutateWorkspace(w, { ...op, taskId: 'missing' })).toThrow();
    w = mutateWorkspace(w, { ...op, host: 'beta', taskId: null });
    expect(w.jobLinks).toHaveLength(2);
    expect(mutateWorkspace(w, {type:'deleteTask', id:'path'}).jobLinks?.map(link => link.taskId)).toEqual(['C2']);
  });
  it('starts with an editable all-todo research plan, never fabricated computation results', () => {
    const w = createInitialWorkspace();
    expect(w.tasks).toHaveLength(8);
    expect(w.tasks.every(t => t.status === 'todo')).toBe(true);
    expect(w.runs).toEqual([]);
    expect(w.dependencies).toHaveLength(4);
    expect(validateWorkspace(JSON.parse(JSON.stringify(w)))).toEqual(w);
  });

  it('aggregates group status and inherits prerequisites through arbitrary levels', () => {
    let w = edge(workspace(task('prerequisite'), task('group'), task('subgroup', 'group'), task('leaf', 'subgroup')), 'prerequisite', 'group');
    expect(blockingTasks(w, 'leaf').map(t => t.id)).toEqual(['prerequisite']);
    expect(() => status(w, 'leaf', 'running')).toThrow('前置任务');
    w = status(w, 'prerequisite', 'done');
    w = status(w, 'leaf', 'running');
    expect(effectiveStatus(w, 'group')).toBe('running');
    w = status(w, 'leaf', 'done');
    expect(effectiveStatus(w, 'group')).toBe('done');
    expect(() => status(w, 'group', 'done')).toThrow('自动汇总');
    expect(descendants(w, 'group')).toEqual(['subgroup', 'leaf']);
  });

  it('waits for all children of a prerequisite group and exposes failed aggregate state', () => {
    let w = edge(workspace(task('group'), task('one', 'group'), task('two', 'group'), task('next')), 'group', 'next');
    w = status(w, 'one', 'done');
    expect(blockingTasks(w, 'next').map(t => t.id)).toEqual(['group']);
    w = status(w, 'two', 'failed');
    expect(effectiveStatus(w, 'group')).toBe('failed');
    expect(() => status(w, 'next', 'done')).toThrow('前置任务');
    w = status(w, 'two', 'done');
    expect(blockingTasks(w, 'next')).toEqual([]);
  });

  it('rejects direct, self and ancestor dependency cycles atomically', () => {
    const original = workspace(task('a'), task('b'), task('child', 'a'));
    const w = edge(original, 'a', 'b');
    expect(() => edge(w, 'b', 'a')).toThrow('循环');
    expect(() => edge(w, 'a', 'a')).toThrow('自己');
    expect(() => edge(w, 'a', 'child')).toThrow('父任务');
    expect(() => edge(w, 'child', 'a')).toThrow('父任务');
    expect(original.dependencies).toEqual([]);
    expect(w.dependencies).toHaveLength(1);
  });

  it('rejects cycles hidden by group dependencies, but permits sibling sequences', () => {
    let w = workspace(task('group-a'), task('a1', 'group-a'), task('a2', 'group-a'), task('group-b'), task('b1', 'group-b'));
    w = edge(w, 'a1', 'a2');
    w = edge(w, 'group-a', 'group-b');
    expect(() => edge(w, 'b1', 'a1')).toThrow('循环');
    // This cycle has no cycle in the explicit dependency edges considered alone.
    expect(w.dependencies).toHaveLength(2);
  });

  it('offers only admissible prerequisite choices across nested groups, inherited edges and partial completion', () => {
    let w = workspace(task('before'), task('a'), task('target','a'), task('inside','target'), task('sibling','a'),
      task('b'), task('after','b'), task('other','b'), task('done'));
    w = edge(w, 'before', 'a');
    w = edge(w, 'inside', 'after');
    w = status(w, 'done', 'done');
    expect(prerequisiteCandidates(w,'target').map(t => t.id)).toEqual(['sibling','other','done']);
    for (const source of ['target','inside','a','after','b']) expect(() => edge(w,source,'target')).toThrow();
    w = edge(w, 'other', 'target');
    expect(prerequisiteCandidates(w,'target').map(t => t.id)).toEqual(['sibling','done']);
    w = status(w,'before','done');
    w = status(w,'other','done');
    w = status(w,'inside','running');
    expect(prerequisiteCandidates(w,'target').map(t => t.id)).toEqual(['done']);
    expect(() => edge(w,'sibling','target')).toThrow('前置任务');
  });

  it('does not let completed or running dependents silently outlive a reopened prerequisite', () => {
    let w = edge(workspace(task('a'), task('b')), 'a', 'b');
    w = status(w, 'a', 'done');
    w = status(w, 'b', 'running');
    expect(() => status(w, 'a', 'todo')).toThrow('前置任务');
    w = status(w, 'b', 'done');
    expect(() => status(w, 'a', 'failed')).toThrow('前置任务');
    w = status(w, 'b', 'todo');
    expect(status(w, 'a', 'todo').tasks.find(t => t.id === 'a')?.status).toBe('todo');
  });

  it('rejects adding unmet prerequisites to completed tasks and preserves existing state', () => {
    const w = status(workspace(task('a'), task('b')), 'b', 'done');
    expect(() => edge(w, 'a', 'b')).toThrow('前置任务');
    expect(w.dependencies).toEqual([]);
  });

  it('removes a subtree with its dependency links and run records while retaining unrelated tasks', () => {
    let w = edge(workspace(task('root'), task('child', 'root'), task('grandchild', 'child'), task('outside')), 'grandchild', 'outside');
    w.runs.push({ id: 'old-run', taskId: 'grandchild', mode: 'execute', status: 'failed', output: 'failed safely', startedAt: date, finishedAt: date });
    const next = mutateWorkspace(w, { type: 'deleteTask', id: 'root' });
    expect(next.tasks.map(t => t.id)).toEqual(['outside']);
    expect(next.dependencies).toEqual([]);
    expect(next.runs).toEqual([]);
    expect(w.tasks).toHaveLength(4);
  });

  it('protects active executions from status changes, deletion and decomposition', () => {
    const w = workspace(task('root'), task('leaf', 'root'));
    w.runs.push({ id: 'run', taskId: 'leaf', mode: 'execute', status: 'running', startedAt: date, output: '' });
    expect(() => mutateWorkspace(w, { type: 'deleteTask', id: 'root' })).toThrow('仍在运行');
    expect(() => status(w, 'leaf', 'done')).toThrow('正在运行');
    expect(() => mutateWorkspace(w, { type: 'addTask', parentId: 'leaf', title: 'new' })).toThrow('正在执行');
  });

  it('applies reviewed Codex decomposition atomically with mapped dependencies and idempotent retries', () => {
    const w = workspace(task('root'));
    w.runs.push({ id: 'proposal', taskId: 'root', mode: 'plan', status: 'succeeded', startedAt: date, finishedAt: date, output: 'Review before applying.', plan: [
      { id: 'prepare', title: '准备输入', description: 'Check inputs.', dependsOn: [] },
      { id: 'check', title: '检查结果', description: 'Check evidence.', dependsOn: ['prepare'] },
    ] });
    const next = mutateWorkspace(w, { type: 'applyPlan', runId: 'proposal' });
    expect(next.tasks).toHaveLength(3);
    const prepare = next.tasks.find(t => t.title === '准备输入')!;
    const check = next.tasks.find(t => t.title === '检查结果')!;
    expect(prepare.parentId).toBe('root'); expect(check.parentId).toBe('root');
    expect(next.dependencies[0]).toMatchObject({ source: prepare.id, target: check.id });
    expect(next.runs[0].applied).toBe(true);
    expect(mutateWorkspace(next, { type: 'applyPlan', runId: 'proposal' })).toBe(next);
    expect(w.tasks).toHaveLength(1);
  });

  it('creates an editable todo subtree in one revision and remembers the original request across edits and reloads', () => {
    const before = workspace({...task('project'), collapsed: true}, {...task('old', 'project'), position: {x: 360, y: 680}});
    const op = {...workflowPlan(), parentId: 'project'};
    const after = mutateWorkspace(before, op);
    const [root, prepare, review] = after.tasks.slice(-3);
    expect(root).toMatchObject({id: op.rootId, parentId: 'project', workflowSource: {
      packageId:'dft-skill-platform', version:'1.0.0', path:op.sourcePath,
    }});
    expect(after.tasks[0].collapsed).toBe(false);
    expect(root.position.y).toBeGreaterThan(680);
    expect(prepare.parentId).toBe(root.id);
    expect(review.parentId).toBe(root.id);
    expect(after.dependencies).toEqual([{id:expect.any(String),source:prepare.id,target:review.id}]);
    expect(after.revision).toBe(before.revision+1);
    expect(after.runs).toEqual([]);
    expect(after.tasks.every(t=>t.status==='todo')).toBe(true);
    expect(before.tasks).toHaveLength(2);

    const edited = mutateWorkspace(after, {type:'updateTask',id:root.id,patch:{title:'已修改名称'}});
    const restored = validateWorkspace(JSON.parse(JSON.stringify(edited)));
    expect(mutateWorkspace(restored, op)).toBe(restored);
    expect(()=>mutateWorkspace(restored, {...op, steps:op.steps.slice(0,1)})).toThrow('另一项创建操作');
    expect(()=>mutateWorkspace(restored, {...op, rootId: prepare.id})).toThrow('另一项创建操作');
    expect(mutateWorkspace(workspace(), {...op,parentId:null}).tasks[0].parentId).toBeNull();
  });

  it('rejects invalid plans, links and full workspaces without partial nodes', () => {
    const original = workspace(task('project'), {...task('completed'),status:'done'}, {...task('running'),status:'running'});
    const op=workflowPlan();
    for (const bad of [
      {...op, parentId:'missing'}, {...op,parentId:'completed'}, {...op,parentId:'running'},
      {...op, steps:[{...op.steps[0],dependsOn:['missing']}]},
      {...op, steps:[{...op.steps[0],dependsOn:['review']},op.steps[1]]},
      {...op, sourcePath:'skills/vasp-go-workflow/SKILL.md'}, {...op, sourcePath:'pipelines/missing.yaml'},
    ]) expect(()=>mutateWorkspace(original,bad)).toThrow();
    expect(original.tasks).toHaveLength(3);
    expect(original.dependencies).toEqual([]);
    expect(original.revision).toBe(1);
    const full = workspace(...Array.from({length:999},(_,i)=>task('t'+i)));
    expect(()=>mutateWorkspace(full,op)).toThrow();
    expect(full.tasks).toHaveLength(999);
  });

  it('fits the workflow tree within the canvas when a parent sits at the coordinate limit', () => {
    const before=workspace({...task('edge'),position:{x:1e6,y:1e6}});
    const after=mutateWorkspace(before,{...workflowPlan(),parentId:'edge',sourcePath:'pipelines/frequency_audit_only.yaml'});
    expect(after.tasks).toHaveLength(4);
    expect(after.tasks.every(t=>Math.abs(t.position.x)<=1e6 && Math.abs(t.position.y)<=1e6)).toBe(true);
  });

  it('finds space for new children across branches and leaves all existing card positions untouched', () => {
    let w = workspace();
    function add(title: string, parentId?: string) {
      const before = w.tasks.map(t => ({...t.position}));
      w = mutateWorkspace(w, {type: 'addTask', title, parentId});
      expect(w.tasks.slice(0, -1).map(t => t.position)).toEqual(before);
      return w.tasks.at(-1)!;
    }
    const a = add('A'), b = add('B');
    add('A1', a.id);
    const a2 = add('A2', a.id);
    w = mutateWorkspace(w, {type: 'updateTask', id: a2.id, patch: {position: {x: a2.position.x + 100, y: b.position.y + 15}}});
    const b1 = add('B1', b.id);
    const near = w.tasks.filter(t => t.id !== b1.id && Math.abs(t.position.x - b1.position.x) < 280);
    expect(near.every(t => Math.abs(t.position.y - b1.position.y) >= 210)).toBe(true);
    const edge = workspace({...task('parent'),position:{x:1e6,y:1e6}}, {...task('occupied'),position:{x:1e6 - 360,y:1e6}});
    const child = mutateWorkspace(edge, {type:'addTask',title:'child',parentId:'parent'}).tasks.at(-1)!;
    expect(child.position).toEqual({x:1e6 - 360,y:1e6 - 210});
  });

  it('inserts and orders both project roots and subtasks without changing dependency order', () => {
    const before = edge(workspace(task('A'), task('B'), task('A1','A'), task('A2','A')), 'A1', 'A2');
    const op = {type:'addTask' as const, id:crypto.randomUUID(), title:'新步骤', parentId:'A', relativeTo:{siblingId:'A2', side:'before' as const}};
    const inserted = mutateWorkspace(before, op);
    const peers = (w: Workspace, parentId: string | null) => w.tasks.filter(t => t.parentId === parentId).map(t => t.id);
    expect(peers(inserted,'A')).toEqual(['A1',op.id,'A2']);
    expect(mutateWorkspace(inserted,op)).toBe(inserted);
    expect(() => mutateWorkspace(inserted,{...op,title:'另一个任务'})).toThrow('编号');
    const reordered = mutateWorkspace(inserted,{type:'moveTask',id:'A2',parentId:'A',relativeTo:{siblingId:'A1',side:'before'}});
    expect(peers(reordered,'A')).toEqual(['A2','A1',op.id]);
    expect(reordered.dependencies).toEqual(before.dependencies);
    const promoted = mutateWorkspace(reordered,{type:'moveTask',id:op.id,parentId:null,relativeTo:{siblingId:'A',side:'after'}});
    expect(peers(promoted,null)).toEqual(['A',op.id,'B']);
    const newRoot = mutateWorkspace(promoted,{type:'addTask',title:'第一个项目',relativeTo:{siblingId:'A',side:'before'}});
    expect(newRoot.tasks.filter(t => !t.parentId).map(t => t.title)).toEqual(['第一个项目','A','新步骤','B']);
    const movedLast = mutateWorkspace(newRoot,{type:'moveTask',id:'A2',parentId:'A'});
    expect(peers(movedLast,'A')).toEqual(['A1','A2']);
    expect(mutateWorkspace(movedLast,{type:'moveTask',id:'A2',parentId:'A'})).toBe(movedLast);
    expect(peers(before,'A')).toEqual(['A1','A2']);
  });

  it('reparents a full branch while preserving descendants, job links, runs, positions and dependency IDs', () => {
    const before = edge(workspace(task('A'),task('branch','A'),task('leaf','branch'),task('B'),task('anchor','B')), 'leaf','anchor');
    before.jobLinks = [{host:'lab',jobId:'47',taskId:'leaf'}];
    before.runs = [{id:'past',taskId:'leaf',mode:'plan',status:'failed',startedAt:date,output:'sample'}];
    before.tasks[3].collapsed = true;
    const moved = mutateWorkspace(before,{type:'moveTask',id:'branch',parentId:'B',relativeTo:{siblingId:'anchor',side:'before'}});
    expect(moved.tasks.filter(t=>t.parentId==='B').map(t=>t.id)).toEqual(['branch','anchor']);
    expect(moved.tasks.find(t=>t.id==='leaf')).toEqual(before.tasks[2]);
    expect(moved.tasks.find(t=>t.id==='branch')?.position).toEqual(before.tasks[1].position);
    expect(moved.tasks.find(t=>t.id==='B')?.collapsed).toBe(false);
    expect(moved.jobLinks).toEqual(before.jobLinks);
    expect(moved.runs).toEqual(before.runs);
    expect(moved.dependencies).toEqual(before.dependencies);
    expect(validateWorkspace(JSON.parse(JSON.stringify(moved)))).toEqual(moved);
  });

  it('rejects stale anchors, self/descendant moves and dependency violations without saving a partial tree', () => {
    const before = edge(workspace(task('A'),task('branch','A'),task('leaf','branch'),task('B'),task('B1','B'),task('done')), 'A','B');
    before.tasks[5].status = 'done';
    const snapshot = structuredClone(before);
    for (const target of ['branch','leaf','done']) {
      expect(() => mutateWorkspace(before,{type:'moveTask',id:'branch',parentId:target})).toThrow();
    }
    for (const anchor of ['branch','missing','B1']) {
      expect(() => mutateWorkspace(before,{type:'moveTask',id:'branch',parentId:'A',relativeTo:{siblingId:anchor,side:'after'}})).toThrow();
    }
    expect(() => mutateWorkspace(before,{type:'addTask',title:'new',parentId:'A',relativeTo:{siblingId:'B1',side:'after'}})).toThrow();
    expect(() => mutateWorkspace(before,{type:'moveTask',id:'A',parentId:'B1'})).toThrow();
    expect(() => mutateWorkspace(before,{type:'moveTask',id:'done',parentId:'B'})).toThrow('前置任务');
    expect(before).toEqual(snapshot);
  });

  it('protects active descendants, affected parents, and independent scripts waiting on a changed group', () => {
    let before = workspace(task('A'),task('branch','A'),task('leaf','branch'),task('B'),task('outside'));
    const move: Operation = {type:'moveTask',id:'branch',parentId:'B'};
    for (const id of ['A','branch','leaf','B']) {
      expect(() => mutateWorkspace(before,move,new Set([id]))).toThrow('仍在运行');
    }
    expect(mutateWorkspace(before,move,new Set(['outside'])).tasks.find(t=>t.id==='branch')?.parentId).toBe('B');
    expect(() => mutateWorkspace(status(before,'leaf','running'),move)).toThrow('仍在运行');
    before = edge(status(before,'leaf','done'),'A','outside');
    expect(() => mutateWorkspace(before,move,new Set(['outside']))).toThrow('正在运行的方案脚本');
    expect(() => mutateWorkspace(status(before,'outside','running'),move)).toThrow('前置任务');
  });

  it('rejects malformed and cyclic imported plans before any tasks are added', () => {
    const w = workspace(task('root'));
    w.runs.push({ id: 'proposal', taskId: 'root', mode: 'plan', status: 'succeeded', startedAt: date, output: '', plan: [
      { id: 'a', title: 'A', description: '', dependsOn: ['b'] },
      { id: 'b', title: 'B', description: '', dependsOn: ['a'] },
    ] });
    expect(() => mutateWorkspace(w, { type: 'applyPlan', runId: 'proposal' })).toThrow('循环');
    expect(w.tasks).toHaveLength(1);
    w.runs[0].plan![0].dependsOn = ['missing'];
    expect(() => validateWorkspace(w)).toThrow('不存在的子任务');
  });

  it('validates imported IDs, hierarchy, numbers, unknown fields and impossible completion', () => {
    expect(() => validateWorkspace(workspace(task('same'), task('same')))).toThrow('重复');
    expect(() => validateWorkspace(workspace(task('a', 'b'), task('b', 'a')))).toThrow('循环');
    expect(() => validateWorkspace(workspace(task('a', 'missing')))).toThrow('父任务不存在');
    const w = workspace(task('a')); w.tasks[0].position.x = Infinity;
    expect(() => validateWorkspace(w)).toThrow('格式无效');
    expect(() => validateWorkspace({ ...workspace(task('a')), secret: 'unknown' })).toThrow('格式无效');
    const blocked = workspace(task('a'), { ...task('b'), status: 'done' });
    blocked.dependencies.push({ id: 'dep', source: 'a', target: 'b' });
    expect(() => validateWorkspace(blocked)).toThrow('前置任务');
  });

  it('increments revisions and does not mutate original data when renaming or moving', () => {
    const w = workspace(task('a'));
    const next = mutateWorkspace(w, { type: 'layout', positions: [{ id: 'a', x: 200, y: -10 }] });
    expect(next.revision).toBe(w.revision + 1);
    expect(next.tasks[0].position).toEqual({ x: 200, y: -10 });
    expect(w.tasks[0].position).toEqual({ x: 0, y: 0 });
    expect(() => mutateWorkspace(w, { type: 'updateTask', id: 'a', patch: { parentId: 'a' } as any })).toThrow('格式无效');
  });

  it('supports deeply nested tasks without a fixed three-level hierarchy or recursive overflow', () => {
    const chain = Array.from({ length: 1000 }, (_, i) => task(`t${i}`, i ? `t${i - 1}` : null));
    chain[999].status = 'done';
    const w = validateWorkspace(workspace(...chain));
    expect(effectiveStatus(w, 't0')).toBe('done');
    expect(descendants(w, 't0')).toHaveLength(999);
  });
});
