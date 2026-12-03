import { describe, expect, it } from 'vitest';
import { blockingTasks } from '../src/tasks/model';
import { getNodeState } from '../src/tasks/node-state';
import type { Task, TaskStatus, Workspace } from '../src/tasks/types';

const timestamp = '2026-12-01T00:00:00Z';
function task(id: string, parentId: string | null = null, status: TaskStatus = 'todo'): Task {
  return { id, parentId, title: id, status, description: '', notes: '', collapsed: false,
    position: { x: 0, y: 0 }, createdAt: timestamp, updatedAt: timestamp };
}
function workspace(tasks: Task[], edges: [string, string][] = []): Workspace {
  return { schemaVersion: 1, revision: 1, name: '测试课题', tasks, updatedAt: timestamp, runs: [],
    dependencies: edges.map(([source, target], i) => ({ source, target, id: String(i) })) };
}

describe('node work status', () => {
  it('summarizes direct branches by leaf outcomes at arbitrary depth in the existing tree order', () => {
    const w = workspace([
      task('project'), task('simulation', 'project'), task('network', 'project'),
      task('reaction', 'network'), task('kmc', 'simulation', 'running'), task('path', 'reaction'),
      task('transition', 'path'), task('ts', 'transition', 'failed'), task('endpoint', 'reaction', 'done'),
      task('other project'), task('outside', 'other project', 'failed'),
    ]);
    const root = getNodeState(w, 'project')!;
    expect(root.status).toBe('failed');
    expect(root.children.map(row => [row.task.id, row.status, row.leafCounts.total])).toEqual([
      ['simulation', 'running', 1], ['network', 'failed', 2],
    ]);
    expect(root.leafCounts).toEqual({ total: 3, todo: 0, running: 1, done: 1, failed: 1, blocked: 0 });
    expect(root.issues.map(issue => issue.task.id)).toEqual(['ts']);
    const leaf = getNodeState(w, root.issues[0].task.id)!;
    expect(leaf.breadcrumb.map(t => t.id)).toEqual(['project', 'network', 'reaction', 'path', 'transition', 'ts']);
    expect(leaf.memberIds).toEqual(new Set(['ts']));
    expect(leaf.leafCounts.total).toBe(1);
    expect(leaf.children).toEqual([]);
    expect(root.memberIds.has('outside')).toBe(false);
  });

  it('carries unmet prerequisites across projects and down the hierarchy with one issue per affected leaf', () => {
    const w = workspace([
      task('external'), task('project'), task('inputs', 'project'), task('step', 'project'),
      task('passed', 'project'), task('review', 'step'), task('failed', 'review', 'failed'),
      task('waiting', 'review'), task('complete', 'passed', 'done'),
    ], [
      ['external', 'step'], ['external', 'failed'], ['inputs', 'review'], ['passed', 'review'],
    ]);
    const selected = getNodeState(w, 'step')!;
    expect(selected.children[0].blockers.map(t => t.id)).toEqual(['external', 'inputs']);
    expect(selected.issues.map(issue => [issue.task.id, issue.kind])).toEqual([
      ['failed', 'failed'], ['waiting', 'blocked'],
    ]);
    expect(selected.leafCounts).toEqual({ total: 2, todo: 1, running: 0, done: 0, failed: 1, blocked: 2 });
    for (const issue of selected.issues) {
      const drilled = getNodeState(w, issue.task.id)!;
      expect(drilled.blockers).toEqual(blockingTasks(w, issue.task.id));
      expect(drilled.blockers).toEqual(issue.blockers);
      expect(issue.blockers.map(source => getNodeState(w, source.id)?.task.id)).toEqual(['external', 'inputs']);
    }
    expect(selected.blockers.map(t => t.id)).toEqual(['external']);
    expect(selected.memberIds.has('external')).toBe(false);
  });

  it('keeps manual and scientific outcomes independent of an assistant run even in older workspaces', () => {
    const w = workspace([task('project'), task('result', 'project')]);
    w.runs.push({ id: 'run', taskId: 'result', mode: 'execute', status: 'succeeded',
      startedAt: timestamp, finishedAt: timestamp, exitCode: 0, output: '执行结束' });
    const state = getNodeState(w, 'project')!;
    expect(state.leafCounts).toEqual({ total: 1, todo: 1, running: 0, done: 0, failed: 0, blocked: 0 });
    expect(state.status).toBe('todo');
    expect(state.issues).toEqual([]);
    expect(getNodeState(w, 'removed')).toBeUndefined();
  });
});
