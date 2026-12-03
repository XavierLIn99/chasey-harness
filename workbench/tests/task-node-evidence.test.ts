import { act, createElement, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NodeEvidence } from '../src/tasks/NodeEvidence';
import type { ClusterRow } from '../src/tasks/clusters';
import { createInitialWorkspace } from '../src/tasks/model';
import { getNodeState } from '../src/tasks/node-state';
import { ruleKey, type TrackingField } from '../src/tasks/tracking';
import type { TaskRun } from '../src/tasks/types';

type Props = ComponentProps<typeof NodeEvidence>;
let cleanup: () => Promise<void>;
beforeEach(() => vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true));
afterEach(async () => { await cleanup?.(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function mount(props: Props) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  cleanup = async () => { await act(async () => root.unmount()); el.remove(); };
  const render = async (next: Props) => { await act(async () => root.render(createElement(NodeEvidence, next))); };
  await render(props);
  return { el, render };
}
const submittedAt = '2026-10-12T18:00:00';
const ref = {host: 'compute-a', jobId: '4857', submittedAt};
const field: TrackingField = {id: 'barrier', name: '过渡能垒', unit: 'eV', kind: 'number',
  source: {file: 'summary.json', format: 'json', selector: 'barrier'}};
function observation(): ClusterRow {
  return {id: ref.host, observation: {
    connected: true, scheduler: 'Slurm', checkedAt: '2020-10-12T18:23:00.000Z', vasp: 'binary',
    jobs: {total: 2, sample: [{id: ref.jobId, submittedAt, state: 'RUNNING', directory: '/scratch/active',
      calculation: {type: 'go', software: 'VASP', basis: 'output', energy: -19.57},
      files: {profile: 'go', readings: {barrier: {rule: ruleKey(field), value: 0.43}}}},
      {id: ref.jobId, submittedAt: '2026-10-11T12:00:00', state: 'COMPLETED', directory: '/scratch/old'}]},
  }};
}
function setup() {
  const workspace = createInitialWorkspace();
  const [project, stage, leaf, , sibling] = workspace.tasks;
  workspace.jobLinks = [{...ref, taskId: leaf.id}];
  project.projectResources = {hosts: [], directories: [{host: 'store', path: '/shared/project'}]};
  workspace.trackingTypes = [{id: 'go', name: '优化', metrics: ['energy'], fields: [field]}];
  const run = (id: string, taskId: string, dir: string): TaskRun => ({id, taskId, directory: dir,
    mode: 'execute', status: 'succeeded', output: '', startedAt: new Date().toISOString()});
  workspace.runs = [run('included', leaf.id, '/local/output'), run('sibling', sibling.id, '/local/other')];
  const request = vi.fn(async () => ({rows: [observation()], minutes: 5}));
  const props: Props = {node: getNodeState(workspace, stage.id)!, workspace, request: request as Props['request'],
    onFolder: vi.fn(), onTracking: vi.fn(), onNode: vi.fn()};
  return {props, request, leaf, sibling, project};
}

it('shows nested work with exact sampled and configured readings, scoped navigation and inherited project storage', async () => {
  const {props, request, leaf, project, sibling} = setup();
  const {el, render} = await mount(props);
  expect(request.mock.calls).toEqual([['clusters/monitor']]);
  expect(el.textContent).toContain('E0 -19.57 eV');
  expect(el.textContent).toContain('过渡能垒 · 0.43 eV');
  expect(el.textContent).toContain('已过期');
  expect(el.textContent).toContain('课题目录 · ' + project.title);
  expect(el.textContent).not.toContain('/scratch/old');
  expect(el.textContent).not.toContain('/local/other');
  expect(el.querySelector('time')?.dateTime).toBe(observation().observation?.checkedAt);
  async function click(text: string) {
    const button = [...el.querySelectorAll('button')].find(b => b.textContent === text)!;
    await act(async () => button.click());
  }
  await click(leaf.title); await click('/scratch/active'); await click('/local/output'); await click('/shared/project'); await click('查看作业');
  expect(props.onNode).toHaveBeenCalledWith(leaf.id);
  expect(props.onTracking).toHaveBeenCalledWith(ref.host, project.id, expect.objectContaining(ref));
  expect(vi.mocked(props.onFolder).mock.calls.map(([x]) => x)).toEqual([
    {host: ref.host, path: '/scratch/active'}, {host: 'local', path: '/local/output'}, {host: 'store', path: '/shared/project'},
  ]);
  await render({...props, node: getNodeState(props.workspace, sibling.id)!});
  expect(el.textContent).toContain('本层还没有关联作业');
  expect(el.textContent).toContain('/local/other');
  expect(el.textContent).not.toContain('-19.57');
  expect(el.textContent).not.toContain('/scratch/active');
});

it('preserves recorded associations when offline and reads a fresh monitor snapshot after retry', async () => {
  const {props, request} = setup();
  request.mockRejectedValueOnce(new Error('连接中断'));
  const {el} = await mount(props);
  expect(el.querySelector('[role="alert"]')?.textContent).toContain('连接中断');
  expect(el.textContent).toContain('4857');
  expect(el.textContent).not.toContain('-19.57');
  await act(async () => [...el.querySelectorAll('button')].find(b => b.textContent === '重试')!.click());
  expect(el.querySelector('[role="alert"]')).toBeNull();
  expect(el.textContent).toContain('E0 -19.57 eV');
});

it('reflects new readings on the read-only polling interval', async () => {
  vi.useFakeTimers();
  const {props, request} = setup();
  const {el} = await mount(props);
  const row = observation();
  row.observation!.jobs!.sample[0].calculation!.energy = -20.01;
  request.mockResolvedValueOnce({rows: [row], minutes: 5});
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(el.textContent).toContain('E0 -20.01 eV');
  expect(request.mock.calls).toEqual([['clusters/monitor'], ['clusters/monitor']]);
});

it('keeps manually recorded fields after an automatically recognised job leaves the queue', async () => {
  const {props, request} = setup();
  props.workspace.trackingTypes![0].fields.push({id: 'estimate', name: '反应能', kind: 'number', unit: 'eV'});
  props.workspace.jobMonitors = [{...ref, readings: [{profile: 'go', field: 'estimate', value: 0}]}];
  const row = observation();
  row.observation!.jobs!.sample.shift();
  request.mockResolvedValueOnce({rows: [row], minutes: 5});
  const {el} = await mount(props);
  expect(el.textContent).toContain('未列入本次快照');
  expect(el.textContent).toContain('手工记录 · 优化 · 反应能 · 0 eV');
  expect(el.textContent).not.toContain('/scratch/old');
});
