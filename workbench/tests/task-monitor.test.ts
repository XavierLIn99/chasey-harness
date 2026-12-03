// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inspection, parseInspection } from '../task-server/cluster-inspection';
import { clusterRegistry } from '../task-server/clusters';
import { evaluateMatch } from '../src/tasks/clusters';
import { groupClusters } from '../src/tasks/ClusterChart';

async function fixture(commands: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'chasey-probe-'));
  try {
    for (const name of ['awk', 'id', 'grep', 'getconf']) await symlink('/usr/bin/' + name, join(dir, name));
    for (const [name, script] of Object.entries(commands)) await writeFile(join(dir, name), '#!/bin/sh\n' + script, {mode: 0o700});
    return parseInspection(execFileSync('/bin/bash', ['-c', inspection], {encoding:'utf8',env:{PATH:dir}}));
  } finally { await rm(dir, {recursive:true,force:true}); }
}

test('Slurm returns partition capacity and personal jobs while a broken controller stays distinct from a direct host', async () => {
  const result = await fixture({
    sinfo: "printf 'work*|up|12/4/0/16\\nwork*|up|3/1/0/4\\ncold|down|0/8/0/8\\n'",
    squeue: 'test "$2" = "-u" && test "$3" = "$(id -un)" && printf "123 RUNNING\\n124 PENDING\\n"',
  });
  expect(result).toMatchObject({ scheduler: 'Slurm', queueReady:true, capacity:[{name:'work',unit:'CPU',total:20,idle:5}],
    jobs:{total:2,sample:[{id:'123',state:'RUNNING'},{id:'124',state:'PENDING'}]} });
  const broken = await fixture({sinfo:'exit 1',squeue:'exit 1'});
  expect(broken).toMatchObject({ scheduler:'Slurm',queueReady:false,connected:true });
  expect(broken.jobs).toBeUndefined();
  expect(broken.host).toBeUndefined();
});

test('PBS and Grid Engine use their respective qstat formats and preserve a genuine empty queue', async () => {
  const pbs = await fixture({
    qstat:'case "$1" in -Qf) printf "Queue: work\\n    enabled = True\\n    started = True\\n";; -u) test "$2" = "$(id -un)" && printf "123.site user work task 23 1 8 -- 01:00 R 00:01\\n";; *) exit 1;; esac',
    pbsnodes:'printf "n1\\n    state = free\\n    resources_available.ncpus = 8\\n    resources_assigned.ncpus = 2\\n"',
  });
  expect(pbs).toMatchObject({scheduler:'PBS',queueReady:true,capacity:[{total:8,idle:6}],jobs:{total:1,sample:[{id:'123.site',state:'R'}]}});
  const sge = await fixture({
    qstat:'case "$1" in -g) printf "CLUSTER QUEUE CQLOAD USED RES AVAIL TOTAL\\nmain.q 0.12 3 2 5 10\\n";; -u) test "$2" = "$(id -un)";; *) exit 1;; esac',
  });
  expect(sge).toMatchObject({scheduler:'Grid Engine',queueReady:true,capacity:[{name:'main.q',total:10,idle:5,unit:'slots'}],jobs:{total:0,sample:[]}});
  const limited = await fixture({qstat:'case "$1" in -u) printf "job-ID prior name user state\\n322 0.5 calc user qw\\n";; *) exit 1;; esac'});
  expect(limited).toMatchObject({scheduler:'Grid Engine',queueReady:false,jobs:{total:1,sample:[{id:'322',state:'qw'}]}});
});

test('direct hosts expose machine readings separately and missing queue permissions never imply direct execution', async () => {
  const direct = {...await fixture({nproc:'echo 8'}),checkedAt:new Date().toISOString()};
  expect(direct).toMatchObject({scheduler:'direct',host:{cpu:8}});
  expect(evaluateMatch(direct,'direct')).toBe('符合条件');
  expect(evaluateMatch(direct,'batch')).not.toBe('符合条件');
  const unknown = await fixture({qstat:'exit 1'});
  expect(unknown).toMatchObject({scheduler:'qstat',queueReady:false});
  expect(unknown.jobs).toBeUndefined();
  expect(unknown.host).toBeUndefined();
});

test('pause aborts an in-flight probe, persists across restart and excludes it from matches', async () => {
  const dir = await mkdtemp(join(tmpdir(),'chasey-pause-'));
  try {
    let finish!: () => void;
    let started!: (signal: AbortSignal) => void;
    const beginning = new Promise<AbortSignal>(r => { started = r; });
    const probe = vi.fn(async (_id: string, signal: AbortSignal) => {
      started(signal);
      await new Promise<void>(r => { finish = r; });
      return parseInspection('CHASEY_CLUSTER_V1 Slurm binary');
    });
    const registry = clusterRegistry(dir,probe,async () => ({aliases:['archer2'],includes:false}));
    await registry.change('archer2','add');
    const first = registry.check('archer2');
    const signal = await beginning;
    await registry.configure({id:'archer2',paused:true});
    expect(signal.aborted).toBe(true);
    const cancelled = expect(first).rejects.toThrow('取消');
    finish();
    await cancelled;
    const reopened = clusterRegistry(dir,probe);
    const rows = await reopened.list();
    expect(rows[0]).toMatchObject({paused:true,observation:null});
    expect(groupClusters(rows,'batch',Date.now()).find(g => g.id === 'paused')?.rows).toHaveLength(1);
    await expect(reopened.check('archer2')).rejects.toThrow('暂停');
    await reopened.configure({id:'archer2',paused:false});
    expect((await reopened.list())[0].paused).toBeFalsy();
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test('automatic refresh uses the saved interval, skips paused hosts, and stops in manual mode', async () => {
  const dir = await mkdtemp(join(tmpdir(),'chasey-clock-'));
  const probe = vi.fn(async () => parseInspection('CHASEY_CLUSTER_V1 Slurm binary'));
  const registry = clusterRegistry(dir,probe,async () => ({aliases:['archer2','oasis3'],includes:false}));
  vi.useFakeTimers();
  try {
    await registry.change('archer2','add');
    await registry.change('oasis3','add');
    await registry.configure({id:'oasis3',paused:true});
    await registry.configure({minutes:1});
    await registry.start();
    await vi.advanceTimersByTimeAsync(59000);
    expect(probe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(async () => expect((await registry.list())[0].observation?.connected).toBe(true));
    expect(probe.mock.calls).toHaveLength(1);
    await registry.configure({minutes:0});
    await vi.advanceTimersByTimeAsync(180000);
    expect(probe.mock.calls).toHaveLength(1);
    expect((await clusterRegistry(dir).snapshot()).minutes).toBe(0);
  } finally { registry.stop(); vi.useRealTimers(); await rm(dir,{recursive:true,force:true}); }
});
