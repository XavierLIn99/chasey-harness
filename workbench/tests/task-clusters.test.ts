// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clusterRegistry, parseInspection } from '../task-server/clusters';
import { evaluateMatch, freshForMs, pinnedFirst } from '../src/tasks/clusters';
import { groupClusters } from '../src/tasks/ClusterChart';
import { createInitialWorkspace, mutateWorkspace, validateWorkspace } from '../src/tasks/model';

test('the chart accounts for every host once and reclassifies hosts as requirements or freshness change', () => {
  const now = Date.now();
  const checked = { ...parseInspection('CHASEY_CLUSTER_V1 Slurm binary'), checkedAt: new Date(now).toISOString() };
  const rows = [
    { id: 'gpu', observation: checked },
    { id: 'batch', observation: { ...checked, vasp: null } },
    { id: 'failed', observation: { ...checked, connected: false } },
    { id: 'old', observation: { ...checked, checkedAt: new Date(now - freshForMs).toISOString() } },
    { id: 'new', observation: null },
  ];
  const groups = groupClusters(rows, 'vasp', now);
  expect(Object.fromEntries(groups.map(g => [g.id, g.rows.map(r => r.id)]))).toEqual({
    matched: ['gpu'], environment: ['batch'], unconfirmed: ['failed'], expired: ['old'], unchecked: ['new'],
  });
  expect(groupClusters(rows, 'batch', now).find(g => g.id === 'matched')?.rows).toHaveLength(2);
  expect(groupClusters(rows, 'unset', now).find(g => g.id === 'connected')?.rows).toHaveLength(2);
  expect(groupClusters(rows, 'vasp', now + freshForMs).find(g => g.id === 'expired')?.rows).toHaveLength(4);
});

test('only fresh checks that meet the selected task requirement are counted', () => {
  const now = Date.now();
  const batch = { ...parseInspection('login banner\nCHASEY_CLUSTER_V1 PBS none\n'), checkedAt: new Date(now).toISOString() };
  expect(evaluateMatch(batch, 'batch', now)).toBe('符合条件');
  expect(evaluateMatch(batch, 'vasp', now)).toBe('VASP 未确认');
  const vasp = { ...batch, ...parseInspection('CHASEY_CLUSTER_V1 Slurm module') };
  expect(evaluateMatch(vasp, 'vasp', now)).toBe('符合条件');
  expect(evaluateMatch(vasp, 'vasp', now + freshForMs)).toBe('检查已过期');
  expect(evaluateMatch({ ...vasp, connected: false }, 'vasp', now)).toBe('连接未确认');
  expect(evaluateMatch({ ...vasp, scheduler: null }, 'vasp', now)).toBe('队列未确认');
  expect(evaluateMatch(null, 'batch', now)).toBe('尚未检查');
  expect(() => parseInspection('queue unavailable')).toThrow();
});

test('checks only a registered host on request, coalesces requests and reopens the snapshot offline', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chasey-cluster-'));
  try {
    const probe = vi.fn(async () => parseInspection('CHASEY_CLUSTER_V1 Slurm binary'));
    const registry = clusterRegistry(dir, probe, async () => ({aliases:['archer2'], includes:false}));
    expect(await registry.list()).toEqual([]);
    await registry.change('archer2','add');
    await expect(registry.check('unlisted')).rejects.toThrow();
    expect(probe).not.toHaveBeenCalled();
    const [row, repeated] = await Promise.all([registry.check('archer2'), registry.check('archer2')]);
    expect(repeated).toEqual(row);
    expect(probe).toHaveBeenCalledTimes(1);
    expect((await clusterRegistry(dir, probe).list())[0]).toEqual(row);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('old canvases accept a requirement for one task and preserve it through export/import', () => {
  const initial = validateWorkspace(createInitialWorkspace());
  const leaf = initial.tasks.find(task => !initial.tasks.some(t => t.parentId === task.id))!;
  const updated = mutateWorkspace(initial, { type: 'updateTask', id: leaf.id, patch: { computeNeed: 'vasp' } });
  const reopened = validateWorkspace(JSON.parse(JSON.stringify(updated)));
  expect(reopened.tasks.filter(t => t.computeNeed).map(t => t.id)).toEqual([leaf.id]);
  expect(reopened.tasks.find(t => t.id === leaf.id)?.computeNeed).toBe('vasp');
});

test('discovers only explicit Host aliases without returning configuration values', async () => {
  const { parseSshConfig } = await import('../task-server/ssh-config');
  const text = [
    'hOsT = "first" second !excluded *.example # extra', 'Host FIRST',
    '  User local-private-name', '  IdentityFile ~/.ssh/private-key',
    'Match exec "echo unexpected"', '  ProxyCommand some-command',
    'Include conf.d/*', 'Host third', 'Host -invalid path/test',
  ].join('\n');
  expect(parseSshConfig(text)).toEqual({aliases:['first','second','third'], includes:true});
});

test('discovery is local; only a selected, still-configured alias is eligible for checking', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chasey-cluster-selection-'));
  const probe = vi.fn(async () => parseInspection('CHASEY_CLUSTER_V1 Slurm binary'));
  const config = { aliases: ['young', 'mirage'], includes: false };
  try {
    const registry = clusterRegistry(dir, probe, async () => config);
    expect((await registry.discover()).aliases).toContain('young');
    await expect(registry.check('young')).rejects.toThrow();
    await expect(registry.change('other', 'add')).rejects.toThrow();
    await expect(registry.change('bad/name', 'add')).rejects.toThrow();
    await Promise.all([registry.change('young','add'),registry.change('mirage','add')]);
    const reopened = clusterRegistry(dir, probe, async () => config);
    expect((await reopened.list()).map(r=>r.id)).toEqual(['young','mirage']);
    expect(probe).not.toHaveBeenCalled();
    expect((await reopened.check('young')).observation.connected).toBe(true);
    config.aliases = ['mirage'];
    await expect(reopened.check('young')).rejects.toThrow();
    await reopened.change('young','remove');
    expect((await reopened.list()).map(r=>r.id)).not.toContain('young');
    expect(probe).toHaveBeenCalledTimes(1);
  } finally { await rm(dir,{recursive:true,force:true}); }
});


test.each([
  ['older aliases array', ['remote']],
  ['previous monitoring settings', { hosts:['remote'], paused:['remote'], minutes:1 }],
])('migrates %s and persists independent pin, removal and empty-list choices', async (_name, oldConfig) => {
  const dir = await mkdtemp(join(tmpdir(), 'chasey-host-cards-'));
  const probe = vi.fn(async () => parseInspection('CHASEY_CLUSTER_V1 Slurm binary'));
  const open = () => clusterRegistry(dir, probe, async () => ({aliases:['archer2','oasis3','remote'], includes:false}));
  try {
    await writeFile(join(dir, 'ssh-clusters.json'), JSON.stringify(oldConfig));
    const registry = open();
    expect((await registry.list()).map(row => row.id)).toEqual(['archer2','oasis3','remote']);
    await Promise.all([registry.change('remote', 'pin'), registry.change('archer2', 'remove')]);
    await expect(registry.check('archer2')).rejects.toThrow('登记');
    await expect(registry.configure({id:'archer2', paused:false})).rejects.toThrow('登记');
    await expect(registry.change('archer2','pin')).rejects.toThrow('登记');
    expect(pinnedFirst(await open().list()).map(row => row.id)).toEqual(['remote','oasis3']);
    const unpinned = await registry.change('remote','unpin');
    expect(pinnedFirst(unpinned).map(row => row.id)).toEqual(['oasis3','remote']);
    await registry.change('remote','pin');
    await Promise.all([registry.change('remote','remove'),registry.change('oasis3','remove')]);
    expect(await open().list()).toEqual([]);
    await registry.change('remote','add');
    expect(await open().list()).toEqual([{id:'remote',observation:null}]);
    expect(probe).not.toHaveBeenCalled();
  } finally { await rm(dir,{recursive:true,force:true}); }
});
