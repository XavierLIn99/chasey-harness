// @vitest-environment node
import { expect, test, vi } from 'vitest';
import { mkdtemp, rm, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { groupClusters } from '../src/tasks/ClusterChart';
import { clusterRegistry, parseInspection } from '../task-server/clusters';
import { sharedConnection, sharedSsh } from '../task-server/shared-ssh';
import { terminalLogin, type LoginConnection } from '../task-server/cluster-login';

test('one terminal login per selected host verifies resources through the authenticated transport and pause releases it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chasey-connect-test-'));
  let accept!: (connection: LoginConnection) => void;
  const close = vi.fn(async () => {});
  const login = vi.fn(() => new Promise<LoginConnection>(resolve => { accept = resolve; }));
  const probe = vi.fn(async (_id: string, _signal: AbortSignal, _socket?: string) => parseInspection('CHASEY_CLUSTER_V1 Slurm binary'));
  const entries = { aliases: ['example'], includes: false };
  const registry = clusterRegistry(dir, probe, async () => entries, login);
  try {
    await expect(registry.connect('other')).rejects.toThrow('登记');
    await expect(registry.connect('-oProxyCommand')).rejects.toThrow();
    await registry.change('example', 'add');
    await Promise.all([registry.connect('example'), registry.connect('example')]);
    expect(login).toHaveBeenCalledTimes(1);
    expect((await registry.list())[0].login?.state).toBe('waiting');
    expect(probe).not.toHaveBeenCalled();
    accept({controlPath:'test-socket',ping:vi.fn(async () => {}),close});
    await vi.waitFor(async () => expect((await registry.list())[0].observation?.connected).toBe(true));
    expect(probe.mock.calls[0][2]).toBe('test-socket');
    await registry.check('example');
    expect(probe.mock.calls[1][2]).toBe('test-socket');
    expect((await registry.list())[0].login).toBeUndefined();
    await registry.configure({id:'example',paused:true});
    expect(close).toHaveBeenCalledTimes(1);
    await expect(registry.connect('example')).rejects.toThrow('暂停');
    await registry.configure({id:'example',paused:false});
    entries.aliases = [];
    await expect(registry.connect('example')).rejects.toThrow('别名');
    expect(login).toHaveBeenCalledTimes(1);
  } finally { await registry.stop(); await rm(dir,{recursive:true,force:true}); }
});

test('failed authentication can be retried, and removal cancels the pending attempt without probing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chasey-retry-test-'));
  const probe = vi.fn(async () => parseInspection('CHASEY_CLUSTER_V1 PBS none'));
  let signal!: AbortSignal;
  const login = vi.fn(async (_id: string, incoming: AbortSignal): Promise<LoginConnection> => {
    if (!signal) { signal = incoming; throw new Error('登录未完成'); }
    signal = incoming;
    return new Promise((_resolve,reject) => signal.addEventListener('abort', () => reject(new Error('已取消')), {once:true}));
  });
  const registry = clusterRegistry(dir, probe, async () => ({aliases:['example'],includes:false}), login);
  try {
    await registry.change('example','add');
    await registry.connect('example');
    await vi.waitFor(async () => expect((await registry.list())[0].login?.state).toBe('failed'));
    expect((await registry.list())[0].observation).toBeNull();
    await registry.connect('example');
    await registry.change('example','remove');
    expect(signal.aborted).toBe(true);
    expect(login).toHaveBeenCalledTimes(2);
    expect(probe).not.toHaveBeenCalled();
  } finally { await registry.stop(); await rm(dir,{recursive:true,force:true}); }
});

test('the terminal launch file and result are private and cleaned after success and denied login', async () => {
  let directory = '';
  const signal = new AbortController().signal;
  const complete = (code: number) => async (path: string) => {
    directory = dirname(path);
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    expect((await stat(path)).mode & 0o777).toBe(0o700);
    expect(await readFile(path,'utf8')).toContain('cluster-terminal-login.mjs');
    execFileSync('/bin/sh', ['-n', path]);
    await writeFile(join(directory,'result'), String(code), {mode:0o600});
  };
  const connection = await terminalLogin('example', signal, complete(0));
  expect(connection.controlPath).toBe(join(directory,'cm-%C'));
  await connection.close();
  await expect(stat(directory)).rejects.toMatchObject({code:'ENOENT'});
  await expect(terminalLogin('example', signal, complete(255))).rejects.toThrow('登录未完成');
  await expect(stat(directory)).rejects.toMatchObject({code:'ENOENT'});
});

test('keep-alive works in manual refresh mode, remembers the preference, and never opens a login prompt on a dropped connection', async () => {
  const dir = await mkdtemp(join(tmpdir(),'chasey-keep-test-'));
  const ping = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  const login = vi.fn(async () => ({ controlPath:'test-socket', ping, close }));
  const registry = clusterRegistry(dir, async () => parseInspection('CHASEY_CLUSTER_V1 Slurm binary'),
    async () => ({aliases:['example'], includes:false}), login);
  vi.useFakeTimers();
  try {
    await registry.change('example','add');
    await registry.configure({minutes:0});
    await registry.configure({id:'example',keepAlive:true});
    expect(login).not.toHaveBeenCalled();
    await registry.connect('example');
    await vi.waitFor(async () => expect((await registry.list())[0].holding).toBe(true));
    expect((await clusterRegistry(dir).list())[0]).toMatchObject({keepAlive:true});
    await registry.configure({id:'example',keepAlive:false});
    await vi.advanceTimersByTimeAsync(120000);
    expect(ping).toHaveBeenCalledTimes(1);
    expect((await registry.list())[0].holding).toBeUndefined();
    await registry.configure({id:'example',keepAlive:true});
    await vi.waitFor(() => expect(ping).toHaveBeenCalledTimes(2));
    ping.mockRejectedValueOnce(new Error('session ended'));
    await vi.advanceTimersByTimeAsync(120000);
    await vi.waitFor(async () => expect((await registry.list())[0].observation?.connected).toBe(false));
    const row = (await registry.list())[0];
    expect(row.holding).toBeUndefined();
    expect(row.login?.message).toContain('重新登录');
    expect(groupClusters([row], 'batch', Date.now()).find(g => g.id === 'matched')?.rows).toHaveLength(0);
    expect((await clusterRegistry(dir).list())[0].observation?.connected).toBe(false);
    expect(close).toHaveBeenCalledOnce();
    expect(login).toHaveBeenCalledOnce();
    await registry.check('example');
    const recovered = (await registry.list())[0];
    expect(recovered.observation?.connected).toBe(true);
    expect(recovered.holding).toBeUndefined();
    expect(groupClusters([recovered], 'batch', Date.now()).find(g => g.id === 'matched')?.rows).toHaveLength(1);
    await registry.change('example','remove');
    await registry.change('example','add');
    expect((await registry.list())[0].keepAlive).toBeUndefined();
  } finally { await registry.stop(); vi.useRealTimers(); await rm(dir,{recursive:true,force:true}); }
});

test('timed sessions start on login, close at the deadline despite refreshes, and need an explicit login to renew', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chasey-timed-'));
  const close = vi.fn(async () => {});
  const login = vi.fn(async () => ({ controlPath: 'timed-socket', ping: vi.fn(async () => {}), close }));
  const probe = vi.fn(async (_id: string, _signal: AbortSignal, _socket?: string) => parseInspection('CHASEY_CLUSTER_V1 PBS none'));
  const registry = clusterRegistry(dir, probe, async () => ({ aliases: ['example'], includes: false }), login);
  const preference = { id: 'example', keepAlive: true, keepMinutes: 30 };
  vi.useFakeTimers();
  try {
    await registry.change('example', 'add');
    await expect(registry.configure({ ...preference, keepMinutes: -1 })).rejects.toThrow();
    await registry.configure(preference);
    await vi.advanceTimersByTimeAsync(3600000);
    expect((await registry.list())[0].keepUntil).toBeUndefined();
    expect(login).not.toHaveBeenCalled();
    await registry.connect('example');
    await vi.waitFor(async () => expect((await registry.list())[0]).toMatchObject({ holding: true, observation: { connected: true } }));
    const until = (await registry.list())[0].keepUntil!;
    await vi.advanceTimersByTimeAsync(600000);
    await registry.check('example');
    await registry.configure(preference);
    expect((await registry.list())[0].keepUntil).toBe(until);
    await vi.advanceTimersByTimeAsync(until - Date.now() - 1);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(close).toHaveBeenCalledOnce();
    expect((await registry.list())[0]).toMatchObject({ keepMinutes: 30, login: { state: 'expired' } });
    await registry.check('example');
    expect(probe.mock.calls.at(-1)?.[2]).toBeUndefined();
    expect(login).toHaveBeenCalledOnce();
    const reopened = (await clusterRegistry(dir).list())[0];
    expect(reopened).toMatchObject({ keepAlive: true, keepMinutes: 30 });
    expect(reopened.keepUntil).toBeUndefined();
    await registry.connect('example');
    await vi.waitFor(async () => expect((await registry.list())[0].keepUntil).toBeGreaterThan(until));
    expect(login).toHaveBeenCalledTimes(2);
  } finally { await registry.stop(); vi.useRealTimers(); await rm(dir, { recursive: true, force: true }); }
});

test('changing the duration replaces the deadline for that host only, including a wake past expiry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chasey-duration-'));
  const close = vi.fn(async (_id: string) => {});
  const registry = clusterRegistry(dir, async () => parseInspection('CHASEY_CLUSTER_V1 Slurm binary'),
    async () => ({ aliases: ['short', 'long'], includes: false }),
    async id => ({ controlPath: id, ping: async () => {}, close: () => close(id) }));
  vi.useFakeTimers();
  try {
    await writeFile(join(dir, 'ssh-clusters.json'), JSON.stringify({
      version: 2, hosts: ['short', 'long'], kept: ['short', 'long'], paused: [], minutes: 0,
    }));
    await registry.connect('long');
    await registry.connect('short');
    await vi.waitFor(async () => expect((await registry.list()).every(row => row.holding && !row.login)).toBe(true));
    expect((await registry.list()).every(row => row.keepMinutes === 0 && row.keepUntil === undefined)).toBe(true);
    await registry.configure({ id: 'short', keepAlive: true, keepMinutes: 30 });
    await vi.advanceTimersByTimeAsync(600000);
    await registry.configure({ id: 'short', keepAlive: true, keepMinutes: 60 });
    const until = (await registry.list())[0].keepUntil!;
    expect(until).toBe(Date.now() + 3600000);
    await vi.advanceTimersByTimeAsync(1200000);
    expect(close).not.toHaveBeenCalled();
    vi.setSystemTime(until + 60000);
    const [short, long] = await registry.list();
    expect(short.login?.state).toBe('expired');
    expect(close.mock.calls).toEqual([['short']]);
    expect(long.holding).toBe(true);
    await registry.configure({ id: 'long', keepAlive: true, keepMinutes: 30 });
    await registry.configure({ id: 'long', keepAlive: true, keepMinutes: 0 });
    await vi.advanceTimersByTimeAsync(4 * 3600000);
    expect((await registry.list())[1].holding).toBe(true);
    expect(close.mock.calls).toEqual([['short']]);
  } finally { await registry.stop(); vi.useRealTimers(); await rm(dir, { recursive: true, force: true }); }
});


test('reuse the default SSH session established outside Chasey without opening a terminal or terminating its master', async () => {
  const launch = vi.fn(async () => {});
  const signal = new AbortController().signal;
  const existing = await terminalLogin('example', signal, launch, async () => ({state:'ready', path:'/tmp/mock-ssh'}));
  expect(existing.controlPath).toBe('/tmp/mock-ssh');
  expect(launch).not.toHaveBeenCalled();
  const run = vi.fn(async () => '');
  const attached = sharedConnection(existing.controlPath, run);
  await attached.ping(signal); await attached.close(); await existing.close();
  expect(run).toHaveBeenCalledTimes(1);
  expect(run.mock.calls[0]).toEqual([expect.arrayContaining(['-S','/tmp/mock-ssh','ProxyCommand=/usr/bin/false','true']),signal,30000]);
});

test('terminal login uses the shared configuration and verifies it is available to a second client after authentication', async () => {
  const signal = new AbortController().signal;
  let calls = 0, dir = '';
  const inspect = async () => ({state: ++calls === 1 ? 'idle' as const : 'ready' as const, path:'/test/standard'});
  const complete = async (script: string) => {
    dir = dirname(script);
    expect(await readFile(script,'utf8')).toContain("'shared'");
    await writeFile(join(dir,'result'),'0');
  };
  const session = await terminalLogin('example',signal,complete,inspect);
  expect(session.controlPath).toBe('/test/standard');
  await expect(stat(dir)).rejects.toMatchObject({code:'ENOENT'});
  await session.close();
  await expect(terminalLogin('example',signal,complete,async () => ({state:'idle',path:'/test/standard'}))).rejects.toThrow('共享会话未就绪');
});

test('sharing status distinguishes active, configured, missing and unreadable SSH settings without opening a network session', async () => {
  const config = 'controlmaster auto\ncontrolpersist 600\ncontrolpath /tmp/sock with spaces\n';
  const run = vi.fn(async (args: string[]) => args[0] === '-G' ? config : '');
  expect(await sharedSsh('example',undefined,run)).toEqual({state:'ready',path:'/tmp/sock with spaces'});
  expect(run.mock.calls[1][0]).toEqual(['-F','/dev/null','-S','/tmp/sock with spaces','-O','check','localhost']);
  const inactive = (output: string) => async (args: string[]) => { if (args[0] === '-G') return output; throw Error('no master'); };
  expect((await sharedSsh('example',undefined,inactive(config))).state).toBe('idle');
  expect((await sharedSsh('example',undefined,inactive('controlmaster false'))).state).toBe('unconfigured');
  expect((await sharedSsh('example',undefined,inactive(config.replace('600','no')))).state).toBe('unconfigured');
  expect((await sharedSsh('example',undefined,async () => { throw Error('invalid config'); })).state).toBe('unknown');
  await expect(sharedSsh('-bad')).rejects.toThrow();
});
