import { ancestors, taskStatuses } from './model';
import type { Task, TaskStatus, Workspace } from './types';

export interface NodeLeafCounts extends Record<TaskStatus, number> {
  total: number;
  /** Overlaps the status buckets when a leaf has an unfinished prerequisite. */
  blocked: number;
}

export interface NodeChildState {
  task: Task;
  status: TaskStatus;
  leafCounts: NodeLeafCounts;
  blockers: Task[];
}

export interface NodeIssue {
  kind: 'failed' | 'blocked';
  task: Task;
  blockers: Task[];
}

export interface NodeState extends NodeChildState {
  breadcrumb: Task[];
  memberIds: Set<string>;
  children: NodeChildState[];
  issues: NodeIssue[];
}

const emptyCounts = (): NodeLeafCounts => ({ total: 0, todo: 0, running: 0, done: 0, failed: 0, blocked: 0 });

/** Project an existing workspace onto one selected task, at any depth. */
export function getNodeState(workspace: Workspace, nodeId: string): NodeState | undefined {
  const tasksById = new Map(workspace.tasks.map(task => [task.id, task]));
  const selected = tasksById.get(nodeId);
  if (!selected) return undefined;

  const statuses = taskStatuses(workspace);
  const order = new Map(workspace.tasks.map((task, i) => [task.id, i]));
  const childrenByParent = new Map<string, Task[]>();
  for (const task of workspace.tasks) {
    if (task.parentId === null) continue;
    const siblings = childrenByParent.get(task.parentId);
    if (siblings) siblings.push(task);
    else childrenByParent.set(task.parentId, [task]);
  }

  // Index unfinished prerequisites once, including sources outside the selected subtree.
  const pending = new Map<string, Set<Task>>();
  for (const { source, target } of workspace.dependencies) {
    const task = tasksById.get(source);
    if (!task || statuses.get(source) === 'done') continue;
    const requirements = pending.get(target);
    if (requirements) requirements.add(task);
    else pending.set(target, new Set([task]));
  }
  function blockersFor(task: Task, inherited: Task[]): Task[] {
    const direct = pending.get(task.id);
    if (!direct) return inherited;
    const combined = new Set([...inherited, ...direct]);
    if (combined.size === inherited.length) return inherited;
    return [...combined].sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  }

  const breadcrumb = ancestors(workspace, nodeId).reverse().map(id => tasksById.get(id)!);
  breadcrumb.push(selected);
  const blockers = breadcrumb.reduce<Task[]>((list, task) => blockersFor(task, list), []);
  const children = (childrenByParent.get(nodeId) ?? []).map(task => ({
    task, status: statuses.get(task.id)!, leafCounts: emptyCounts(), blockers: blockersFor(task, blockers),
  }));
  const memberIds = new Set([nodeId]);
  const issues: NodeIssue[] = [];
  const leafCounts = emptyCounts();
  function recordLeaf(task: Task, requirements: Task[], branchCounts?: NodeLeafCounts) {
    for (const counts of branchCounts ? [leafCounts, branchCounts] : [leafCounts]) {
      counts.total++;
      counts[task.status]++;
      if (requirements.length) counts.blocked++;
    }
    if (task.status === 'failed') issues.push({ kind: 'failed', task, blockers: requirements });
    else if (requirements.length) issues.push({ kind: 'blocked', task, blockers: requirements });
  }

  if (!children.length) recordLeaf(selected, blockers);
  for (const child of children) {
    const stack = [{ task: child.task, requirements: child.blockers }];
    while (stack.length) {
      const { task, requirements } = stack.pop()!;
      memberIds.add(task.id);
      const descendants = childrenByParent.get(task.id);
      if (!descendants) {
        recordLeaf(task, requirements, child.leafCounts);
        continue;
      }
      // Reverse-push to keep issues in the same sibling order as the task tree.
      for (let i = descendants.length - 1; i >= 0; i--) {
        const next = descendants[i];
        stack.push({ task: next, requirements: blockersFor(next, requirements) });
      }
    }
  }
  return { task: selected, status: statuses.get(nodeId)!, breadcrumb, blockers, children, memberIds, leafCounts, issues };
}
