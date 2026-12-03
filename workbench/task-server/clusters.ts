import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { isHostAlias, readSshConfig } from './ssh-config.js';
import { terminalLogin, type ClusterLogin, type LoginConnection } from './cluster-login.js';
import { buildInspection, fileRules, parseInspection } from './cluster-inspection.js';
export { parseInspection } from './cluster-inspection.js';
import { refreshIntervals, isKeepMinutes, type KeepMinutes, type MonitorSnapshot, clusterNames, type ClusterId, type ClusterObservation, type ClusterRow } from '../src/tasks/clusters.js';

const exec = promisify(execFile);
const legacyDefaults = Object.keys(clusterNames);
export async function inspect(id: ClusterId, signal: AbortSignal, controlPath?: string, rules?: ReturnType<typeof fileRules>) {
  try {
    const reuse = controlPath && await exec('/usr/bin/ssh', ['-S', controlPath, '-O', 'check', id], { timeout: 2500, signal })
      .then(() => true, () => false);
    const transport = reuse && controlPath ? ['-S', controlPath, '-o', 'ControlMaster=no'] : [];
    const request = exec('/usr/bin/ssh', [...transport, '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8',
      '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no', id, 'bash -l -s'],
    { signal, timeout: 35000, maxBuffer: 2 * 1024 * 1024 });
    request.child.stdin?.on('error', () => { /* The process result reports connection errors. */ });
    request.child.stdin?.end(buildInspection(rules));
    const {stdout} = await request;
    return parseInspection(stdout,rules);
  } catch (err) {
    const error = err as { stderr?: string; killed?: boolean };
    const issue = /permission denied|authentication failed/i.test(error.stderr ?? '') ? '认证未通过，请确认本机 SSH 登录。'
      : /host key verification failed|host identification has changed/i.test(error.stderr ?? '') ? '请核对本机保存的主机密钥。'
      : error.killed ? '检查超时，可稍后重试。' : '无法完成检查，请确认网络和 SSH 配置。';
    return { connected: false, scheduler: null, vasp: null, issue } as const;
  }
}
interface MonitorConfig { version: 2; hosts: string[]; pinned: string[]; kept: string[]; durations: Record<string, KeepMinutes>; paused: string[]; minutes: number }
function durationFor(cfg: MonitorConfig, id: string): KeepMinutes {
  return Object.hasOwn(cfg.durations, id) ? cfg.durations[id] : 0;
}
type Probe = (id: string, signal: AbortSignal, controlPath?: string, rules?: ReturnType<typeof fileRules>) => Promise<Omit<ClusterObservation, 'checkedAt'>>;

export function clusterRegistry(dataDir: string, probe: Probe = inspect, discover = readSshConfig, login: ClusterLogin = terminalLogin) {
  const inFlight = new Map<string, { controller: AbortController; result: Promise<ClusterRow> }>();
  const drafts = new Map<string, { controller: AbortController; result: ReturnType<Probe> }>();
  interface LoginAttempt {
    controller: AbortController;
    status?: ClusterRow['login'];
    connection?: LoginConnection;
    heartbeat?: AbortController;
    timer?: ReturnType<typeof setTimeout>;
    expiryTimer?: ReturnType<typeof setTimeout>;
    keepMinutes?: KeepMinutes;
    keepUntil?: number;
    holding?: boolean;
  }
  const logins = new Map<string, LoginAttempt>();
  const loginWork = new Set<Promise<void>>();
  let stopping = false;
  function trackLogin(work: Promise<void>) {
    loginWork.add(work);
    void work.finally(() => loginWork.delete(work)).catch(() => {});
  }
  const file = (id: string) => join(dataDir, 'cluster-check-' + id + '.json');
  const registryFile = join(dataDir, 'ssh-clusters.json');
  async function config(): Promise<MonitorConfig> {
    try {
      const saved = JSON.parse(await readFile(registryFile, 'utf8'));
      const value = Array.isArray(saved) ? { hosts: saved, paused: [], minutes: 5 } : saved;
      if (!value || (value.version !== undefined && value.version !== 2) || !Array.isArray(value.hosts) || !value.hosts.every(isHostAlias)
        || (value.kept !== undefined && (!Array.isArray(value.kept) || !value.kept.every(isHostAlias)))
        || (value.durations !== undefined && (!value.durations || typeof value.durations !== 'object' || Array.isArray(value.durations)
          || !Object.entries(value.durations).every(([id, duration]) => isHostAlias(id) && isKeepMinutes(duration))))
        || (value.pinned !== undefined && (!Array.isArray(value.pinned) || !value.pinned.every(isHostAlias)))
        || !Array.isArray(value.paused) || !value.paused.every(isHostAlias)
        || !refreshIntervals.some(n => n === value.minutes)) throw new Error('本机监测设置无法读取。');
      // Older files list additions only. The new format stores the complete selection, including an empty one.
      return { version: 2, hosts: value.version === 2 ? value.hosts : [...new Set([...legacyDefaults, ...value.hosts])],
        pinned: value.pinned ?? [], kept: value.kept ?? [], durations: value.durations ?? {}, paused: value.paused, minutes: value.minutes };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        // Old installations could cache observations before saving their first host selection.
        const entries = await readdir(dataDir);
        const hasLegacyChecks = legacyDefaults.some(id => entries.includes('cluster-check-' + id + '.json'));
        return { version: 2, hosts: hasLegacyChecks ? [...legacyDefaults] : [], pinned: [], kept: [], durations: {}, paused: [], minutes: 5 };
      }
      throw error;
    }
  }
  async function save(path: string, value: unknown) {
    const tmp = path + '.' + randomUUID();
    await writeFile(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    await rename(tmp, path);
  }
  let edits = Promise.resolve();
  function serial<T>(work: () => Promise<T>) {
    const next = edits.then(work);
    edits = next.then(() => {}, () => {});
    return next;
  }
  async function snapshot(cfg?: MonitorConfig): Promise<MonitorSnapshot> {
    const settings = cfg ?? await config();
    const rows = await Promise.all(settings.hosts.map(async id => {
      let observation: ClusterObservation | null = null;
      try { observation = JSON.parse(await readFile(file(id), 'utf8')); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
      const attempt = currentLogin(id);
      return { id, observation, ...(settings.kept.includes(id) && { keepAlive: true, keepMinutes: durationFor(settings, id) }),
        ...(attempt?.keepUntil !== undefined && { keepUntil: attempt.keepUntil }), ...(attempt?.holding && { holding: true }),
        ...(attempt?.status && { login: attempt.status }), ...(settings.pinned.includes(id) && { pinned: true }), ...(settings.paused.includes(id) && { paused: true }), ...(inFlight.has(id) && { checking: true }) };
    }));
    return { rows, minutes: settings.minutes, supportsKeepDuration: true };
  }
  function cancelProbe(id: string) {
    inFlight.get(id)?.controller.abort();
    inFlight.delete(id);
    drafts.get(id)?.controller.abort();
    drafts.delete(id);
  }
  function stopKeeping(attempt: LoginAttempt) {
    clearTimeout(attempt.timer);
    clearTimeout(attempt.expiryTimer);
    attempt.keepMinutes = undefined;
    attempt.keepUntil = undefined;
    attempt.heartbeat?.abort();
    attempt.heartbeat = undefined;
    attempt.holding = false;
  }
  function expire(id: string, attempt: LoginAttempt) {
    if (logins.get(id) !== attempt) return;
    cancel(id);
    logins.set(id, { controller: new AbortController(), status: { state: 'expired' } });
  }
  function currentLogin(id: string) {
    const attempt = logins.get(id);
    // Timers may have been suspended while the laptop was asleep.
    if (attempt?.keepUntil !== undefined && Date.now() >= attempt.keepUntil) expire(id, attempt);
    return logins.get(id);
  }
  function startKeeping(id: string, attempt: LoginAttempt, minutes: KeepMinutes) {
    const connection = attempt.connection;
    if (!connection || (attempt.heartbeat && attempt.keepMinutes === minutes)) return;
    stopKeeping(attempt);
    const heartbeat = new AbortController();
    attempt.heartbeat = heartbeat;
    attempt.keepMinutes = minutes;
    if (minutes > 0) {
      const duration = minutes * 60000;
      attempt.keepUntil = Date.now() + duration;
      attempt.expiryTimer = setTimeout(() => expire(id, attempt), duration);
      attempt.expiryTimer.unref();
    }
    const beat = async () => {
      try {
        if (currentLogin(id) !== attempt || heartbeat.signal.aborted) return;
        await connection.ping(heartbeat.signal);
        if (currentLogin(id) !== attempt || heartbeat.signal.aborted) return;
        attempt.holding = true;
        attempt.timer = setTimeout(() => trackLogin(beat()), 120000);
        attempt.timer.unref();
      } catch {
        if (heartbeat.signal.aborted) return;
        const checkedAt = new Date().toISOString();
        await serial(async () => {
          if (heartbeat.signal.aborted || logins.get(id) !== attempt) return;
          stopKeeping(attempt);
          cancelProbe(id);
          attempt.connection = undefined;
          const issue = '保持连接已中断，请点「连入主机」重新登录。';
          attempt.status = { state: 'failed', message: issue };
          try {
            await save(file(id), { checkedAt, connected: false, scheduler: null, vasp: null, issue });
          } finally {
            trackLogin(connection.close());
          }
        });
      }
    };
    trackLogin(beat());
  }
  function cancel(id: string) {
    cancelProbe(id);
    const attempt = logins.get(id);
    logins.delete(id);
    if (attempt) { attempt.controller.abort(); stopKeeping(attempt); }
    if (attempt?.connection) trackLogin(attempt.connection.close());
  }
  async function requireActiveHost(id: string, cfg: MonitorConfig) {
    if (!cfg.hosts.includes(id)) throw new Error('请选择已登记的超算。');
    if (cfg.paused.includes(id)) throw new Error('该主机已暂停监测。');
    if (!(await discover()).aliases.some(name => name.toLowerCase() === id.toLowerCase())) {
      throw new Error('SSH 配置中已找不到这个别名，请重新选择主机。');
    }
  }
  async function finishLogin(id: string, attempt: LoginAttempt) {
    try {
      const connection = await login(id, attempt.controller.signal);
      if (logins.get(id) !== attempt) { await connection.close(); return; }
      attempt.connection = connection;
      attempt.status = { state: 'verifying' };
      await serial(async () => {
        const cfg = await config();
        if (logins.get(id) === attempt && cfg.kept.includes(id)) startKeeping(id, attempt, durationFor(cfg, id));
      });
      if (currentLogin(id) !== attempt || !attempt.connection) return;
      const row = await check(id);
      if (!row.observation?.connected) throw new Error('终端登录成功，资源读取尚未完成。可以点「刷新资源」重试。');
      await serial(async () => {
        if (logins.get(id) !== attempt || !attempt.connection) return;
        attempt.status = undefined;
      });
    } catch (e) {
      if (logins.get(id) === attempt && attempt.status?.state !== 'failed') attempt.status = { state: 'failed', message: (e as Error).message };
    }
  }
  function connect(value: unknown) {
    return serial(async () => {
      if (!isHostAlias(value)) throw new Error('请选择有效的主机。');
      await requireActiveHost(value, await config());
      if (stopping) throw new Error('追追服务正在关闭。');
      const current = logins.get(value)?.status;
      if (current?.state === 'waiting' || current?.state === 'verifying') return current;
      cancel(value);
      const attempt: LoginAttempt = { controller: new AbortController(), status: { state: 'waiting' } };
      logins.set(value, attempt);
      trackLogin(finishLogin(value, attempt));
      return attempt.status;
    });
  }
  function change(value: unknown, action: unknown) {
    return serial(async () => {
      if (!isHostAlias(value)) throw new Error('请选择有效的主机。');
      const cfg = await config();
      const existing = cfg.hosts.find(name => name.toLowerCase() === value.toLowerCase());
      const id = existing ?? value;
      switch (action) {
        case 'add':
          if (!existing) {
            const alias = (await discover()).aliases.find(name => name.toLowerCase() === id.toLowerCase());
            if (!alias) throw new Error('该别名不在当前 SSH 配置中，请重新读取。');
            cfg.hosts.push(alias);
          }
          break;
        case 'remove':
          cfg.hosts = cfg.hosts.filter(name => name !== id);
          cfg.paused = cfg.paused.filter(name => name !== id);
          cfg.pinned = cfg.pinned.filter(name => name !== id);
          cfg.kept = cfg.kept.filter(name => name !== id);
          delete cfg.durations[id];
          break;
        case 'pin':
        case 'unpin':
          if (!existing) throw new Error('请选择已登记的主机。');
          cfg.pinned = cfg.pinned.filter(name => name !== id);
          if (action === 'pin') cfg.pinned.push(id);
          break;
        default:
          throw new Error('无效的主机操作。');
      }
      await save(registryFile, cfg);
      if (action === 'remove') cancel(id);
      return (await snapshot(cfg)).rows;
    });
  }
  function configure(input: Record<string, unknown>) {
    return serial(async () => {
      const cfg = await config();
      const { id, paused, minutes, keepAlive, keepMinutes } = input;
      if (id !== undefined && typeof paused === 'boolean' && minutes === undefined && keepAlive === undefined && keepMinutes === undefined) {
        if (!isHostAlias(id) || !cfg.hosts.includes(id)) throw new Error('请选择已登记的主机。');
        cfg.paused = cfg.paused.filter(name => name !== id);
        if (paused) cfg.paused.push(id);
      } else if (isHostAlias(id) && typeof keepAlive === 'boolean' && paused === undefined && minutes === undefined
        && (keepMinutes === undefined || (keepAlive && isKeepMinutes(keepMinutes)))) {
        if (!cfg.hosts.includes(id)) throw new Error('请选择已登记的主机。');
        cfg.kept = cfg.kept.filter(name => name !== id);
        if (keepAlive) cfg.kept.push(id);
        if (isKeepMinutes(keepMinutes)) cfg.durations[id] = keepMinutes;
      } else if (id === undefined && paused === undefined && keepAlive === undefined && keepMinutes === undefined && refreshIntervals.some(n => n === minutes)) cfg.minutes = minutes as number;
      else throw new Error('请选择有效的监测设置。');
      await save(registryFile, cfg);
      if (typeof id === 'string' && paused === true) cancel(id);
      const attempt = typeof id === 'string' ? currentLogin(id) : undefined;
      if (typeof id === 'string' && attempt && typeof keepAlive === 'boolean') {
        if (keepAlive) startKeeping(id, attempt, durationFor(cfg, id));
        if (!keepAlive) stopKeeping(attempt);
        if (!keepAlive && attempt.status?.state === 'expired') logins.delete(id);
      }
      if (minutes !== undefined && monitoring) schedule(cfg.minutes);
      return snapshot(cfg);
    });
  }
  async function check(value: unknown, autoInterval?: number, generation?: number): Promise<ClusterRow> {
    if (!isHostAlias(value)) throw new Error('请选择已登记的超算。');
    const id = value;
    // Return the in-flight promise in a wrapper so edits can pause a running check.
    const job = await serial(async () => {
      const cfg = await config();
      if (autoInterval !== undefined && (cfg.minutes !== autoInterval || generation !== revision)) throw new Error('刷新计划已变更。');
      await requireActiveHost(id, cfg);
      const attempt = currentLogin(id);
      if (attempt?.status?.state === 'waiting') throw new Error('请先在终端完成登录。');
      const existing = inFlight.get(id);
      if (existing) return existing;
      const controller = new AbortController();
      const result = (async () => {
        const sample = await probe(id, controller.signal, attempt?.connection?.controlPath);
        const observation = { ...sample, checkedAt: new Date().toISOString() };
        return serial(async () => {
          if (controller.signal.aborted) throw new Error('本次资源读取已取消。');
          await save(file(id), observation);
          if (observation.connected && attempt?.connection && attempt.status?.state === 'failed') {
            attempt.status = undefined;
          }
          return { id, observation };
        });
      })().finally(() => {
        if (inFlight.get(id)?.controller === controller) inFlight.delete(id);
      });
      const entry = { controller, result };
      inFlight.set(id, entry);
      return entry;
    });
    return job.result;
  }
  async function probeDraft(id: string, rules: ReturnType<typeof fileRules>) {
    const entry = await serial(async () => {
      if (!isHostAlias(id) || !rules.target) throw new Error('请选择一个有效的作业。');
      await requireActiveHost(id, await config());
      if (stopping) throw new Error('追追服务正在关闭。');
      const login = currentLogin(id);
      if (login?.status?.state === 'waiting' || login?.status?.state === 'verifying') throw new Error('请先完成主机登录验证。');
      if (drafts.has(id)) throw new Error('这台主机正在检查另一份草稿，请稍后重试。');
      const controller = new AbortController();
      const result = probe(id, controller.signal, login?.connection?.controlPath, rules)
        .then(sample => {
          if (controller.signal.aborted) throw new Error('本次检查已取消。');
          return sample;
        }).finally(() => {
          if (drafts.get(id)?.controller === controller) drafts.delete(id);
        });
      const active = { controller, result };
      drafts.set(id, active);
      return active;
    });
    return entry.result;
  }
  let monitoring = false;
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule(minutes: number) {
    const generation = ++revision;
    clearTimeout(timer);
    if (!monitoring || !minutes) return;
    timer = setTimeout(async () => {
      try {
        const { rows } = await snapshot();
        for (const row of rows) {
          if (generation !== revision) break;
          if (row.paused || row.login?.state === 'waiting' || (row.observation && Date.now() - Date.parse(row.observation.checkedAt) < minutes * 60000)) continue;
          try { await check(row.id, minutes, generation); }
          catch (error) { if (generation === revision) console.warn('资源监测', row.id, (error as Error).message); }
        }
      } catch (error) { console.warn('资源监测', (error as Error).message); }
      finally { if (generation === revision) schedule(minutes); }
    }, minutes * 60000);
    timer.unref();
  }
  async function start() {
    await serial(async () => { monitoring = true; schedule((await config()).minutes); });
  }
  function stop() {
    stopping = true;
    monitoring = false;
    schedule(0);
    const inspections = [...drafts.values()].map(d => d.result);
    for (const id of new Set([...inFlight.keys(), ...logins.keys(), ...drafts.keys()])) cancel(id);
    return Promise.allSettled([...loginWork, ...inspections]);
  }
  function connectionPath(id: string) { return currentLogin(id)?.connection?.controlPath; }
  return { list: async () => (await snapshot()).rows, registeredCount: async () => (await config()).hosts.length,
    check, probeDraft, connect, discover, change, configure, snapshot, start, stop, connectionPath };
}
