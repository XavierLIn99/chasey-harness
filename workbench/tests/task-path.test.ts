import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { createInitialWorkspace } from '../src/tasks/model';
import { pathStages, TaskPath } from '../src/tasks/TaskPath';

test('a path keeps independent siblings together and places a join after both branches', () => {
  const workspace = createInitialWorkspace();
  const tasks = ['join','a','b','start'].map(id => ({...workspace.tasks[0],id}));
  workspace.dependencies = [['start','a'],['a','join'],['b','join'],['outside','b']].map(([source,target],i) => ({id:String(i),source,target}));
  expect(pathStages(tasks, workspace).map(group => group.map(t=>t.id))).toEqual([['b','start'],['a'],['join']]);
});

test('a search from a different project finds a folded grandchild by its notes and opens its actual location', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const workspace = createInitialWorkspace();
  const [project, group, leaf] = workspace.tasks;
  group.collapsed = true;
  leaf.notes = 'sample-42';
  const other = { ...project, id: 'other', title: '另一个项目' };
  workspace.tasks.push(other);
  const host = document.createElement('div');
  const root = createRoot(host);
  const onLocate = vi.fn();
  const render = (filter: string) => act(async () => root.render(createElement(TaskPath, {
    workspace, scopeId: other.id, selectedId: null, query: 'SAMPLE-42', filter,
    onScope: vi.fn(), onSelect: vi.fn(), onLocate, onAddRoot: vi.fn(),
  })));
  try {
    await render('done');
    expect(host.textContent).toContain('0 个匹配任务');
    await render('all');
    const result = host.querySelector<HTMLButtonElement>('.task-search-result');
    expect(result?.textContent).toContain(leaf.title);
    expect(result?.textContent).toContain(project.title + ' › ' + group.title);
    await act(async () => result!.click());
    expect(onLocate).toHaveBeenCalledWith(leaf.id);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
