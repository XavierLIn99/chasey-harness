import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, isAbsolute, join } from 'node:path';
import { finished } from 'node:stream/promises';
import { z } from 'zod';

const maxContextBytes = 200 * 1024;
const defaultOutputLimit = 256 * 1024;
const defaultTimeout = 10 * 60_000;
const uuid = z.string().uuid();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const runner = z.enum(['python', 'bash']);
const identity = z.object({
  id: uuid, taskId: z.string().min(1), taskTitle: z.string(), planId: z.string().min(1),
  version: z.number().int().positive(), sha256: digest, runner,
  filename: z.string().min(1).max(120),
});
const runSchema = identity.extend({
  cwd: z.string(), requestedCwd: z.string().nullable(), startedAt: z.string().datetime(),
  finishedAt: z.string().datetime().optional(),
  status: z.enum(['running', 'succeeded', 'failed', 'cancelled']),
  output: z.string(), error: z.string().optional(), exitCode: z.number().int().optional(),
});
export type ExecutionPlanRun = z.infer<typeof runSchema>;
export type PlanRunInput = z.infer<typeof identity> & { script: string; cwd: string | null; taskContext?: unknown };

// The IPC pipe also closes if the app process crashes. A surviving supervisor then
// cleans up the interpreter's process group, including ordinary subprocesses.
const supervise = `
const {spawn} = require('node:child_process');
if (!process.connected) process.exit(1);
const [interpreter, script] = process.argv.slice(1);
const child = spawn(interpreter, [script], {detached: true, stdio: ['ignore', 'inherit', 'inherit']});
function finishGroup() {
  if (!child.pid) return;
  try { process.kill(-child.pid, 'SIGKILL'); }
  catch (error) { if (error.code !== 'ESRCH') process.stderr.write('Could not stop script subprocesses.\\n'); }
}
process.once('disconnect', finishGroup);
process.once('message', finishGroup);
child.once('error', (error) => {
  process.stderr.write('Interpreter failed to start: ' + error.message + '\\n');
  if (process.connected) process.disconnect();
  process.exitCode = 1;
});
child.once('exit', (code, signal) => {
  finishGroup();
  process.off('disconnect', finishGroup);
  if (signal) process.stderr.write('Interpreter stopped (' + signal + ').\\n');
  if (process.connected) process.disconnect();
  process.exitCode = code ?? 1;
});
`;

interface Flight {
  output(): string;
  stop(status: 'failed' | 'cancelled', message: string): void;
  done: Promise<void>;
}

export function executionPlanRuns(dataDir: string, options: {timeoutMs?: number; outputLimit?: number} = {}) {
  const root = join(dataDir, 'execution-plan-runs');
  const records = new Map<string, ExecutionPlanRun>();
  const active = new Map<string, Flight>();
  const outputLimit = options.outputLimit ?? defaultOutputLimit;
  const timeoutMs = options.timeoutMs ?? defaultTimeout;
  let closed = false;
  let changes = Promise.resolve();
  let loaded: Promise<void> | undefined;
  const pendingWrites = new Set<string>();
  const recordPath = (id: string) => join(root,id,'run.json');

  async function persist(record: ExecutionPlanRun) {
    const staging = join(root, record.id, '.' + randomUUID() + '.tmp');
    try {
      await writeFile(staging, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
      await rename(staging, recordPath(record.id));
      pendingWrites.delete(record.id);
    } finally { await rm(staging, { force: true }); }
  }
  async function load() {
    await mkdir(root, { recursive: true, mode: 0o700 });
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !uuid.safeParse(entry.name).success) continue;
      const record = runSchema.parse(JSON.parse(await readFile(recordPath(entry.name), 'utf8')));
      if (record.id !== entry.name) throw Error('脚本执行记录与目录不符。');
      if (record.status === 'running') {
        Object.assign(record, { status:'failed', finishedAt:new Date().toISOString(), error:'追追后台曾中断，这次执行未确认完成。' });
        await persist(record);
      }
      records.set(record.id, record);
    }
  }
  async function ready() {
    loaded ??= load().catch(error => { loaded = undefined; throw error; });
    await loaded;
  }
  function serial<T>(fn: () => Promise<T>) {
    const result = changes.then(fn);
    changes = result.then(() => {}, () => {});
    return result;
  }
  function snapshot(record: ExecutionPlanRun): ExecutionPlanRun {
    return { ...record, output: active.get(record.id)?.output() ?? record.output };
  }

  function launch(record: ExecutionPlanRun) {
    const directory = join(root, record.id);
    const child = spawn(process.execPath, ['-e', supervise,
      record.runner === 'python' ? 'python3' : '/bin/bash', join(directory, 'script', record.filename)], {
      cwd: record.cwd, stdio:['ignore','pipe','pipe','ipc'],
      env: { HOME:homedir(), PATH:process.env.PATH || '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
        LANG:'en_US.UTF-8', TMPDIR:tmpdir(), CHASEY_TASK_CONTEXT:join(directory, 'task-context.json') },
    });
    const chunks: Buffer[] = [];
    let bytes = 0;
    let interruption: {status:'failed' | 'cancelled'; message:string} | undefined;
    const output = () => Buffer.concat(chunks,bytes).toString('utf8');
    function stop(status:'failed' | 'cancelled', message:string) {
      if (interruption) return;
      interruption = {status,message};
      if (child.connected) child.send('stop', () => {});
    }
    function collect(chunk: Buffer) {
      const keep = Math.min(chunk.length, outputLimit - bytes);
      if (keep > 0) { chunks.push(chunk.subarray(0,keep)); bytes += keep; }
      if (keep < chunk.length) stop('failed','脚本输出达到本次上限，已停止运行。');
    }
    child.stdout!.on('data', collect);
    child.stderr!.on('data', collect);
    const timer = setTimeout(() => stop('failed','脚本超过本次时间限制，已停止运行。'), timeoutMs);
    timer.unref();
    const drain = Promise.allSettled([child.stdout!,child.stderr!].map(stream =>
      finished(stream, {writable:false,cleanup:true})));
    const exited = new Promise<{code:number | null; signal:NodeJS.Signals | null}>(resolve => {
      child.once('exit',(code,signal) => resolve({code,signal}));
      child.once('error',() => {
        interruption ??= {status:'failed',message:'本机脚本进程无法启动，请检查目录和解释器。'};
        resolve({code:null,signal:null});
      });
    });
    const done = exited.then(async ({code,signal}) => {
      clearTimeout(timer);
      await drain;
      record.finishedAt = new Date().toISOString();
      record.output = output();
      record.status = interruption?.status ?? (code === 0 ? 'succeeded' : 'failed');
      if (code !== null) record.exitCode = code;
      if (record.status !== 'succeeded') record.error = interruption?.message
        ?? (signal ? '脚本进程被终止：' + signal : '脚本退出码：' + String(code));
      pendingWrites.add(record.id);
      try { await persist(record); }
      catch { /* A disk failure is retried by list() and orderly shutdown. */ }
      finally { active.delete(record.id); }
    });
    active.set(record.id, { output, stop, done });
  }

  function start(input: PlanRunInput): Promise<ExecutionPlanRun> {
    return serial(async () => {
      await ready();
      if (closed) throw Error('追追后台正在关闭。');
      const base = identity.parse(input);
      if (basename(base.filename) !== base.filename || !/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]*$/u.test(base.filename))
        throw Error('脚本文件名无效。');
      if (typeof input.script !== 'string' || createHash('sha256').update(input.script).digest('hex') !== base.sha256)
        throw Error('固定版本的脚本摘要不一致。');
      if (input.cwd !== null && (!isAbsolute(input.cwd) || input.cwd.includes('\0'))) throw Error('工作目录必须是本机绝对路径。');
      const previous = records.get(base.id);
      if (previous) {
        if (previous.taskId !== base.taskId || previous.planId !== base.planId || previous.version !== base.version
          || previous.sha256 !== base.sha256 || previous.requestedCwd !== input.cwd)
          throw Error('这次执行编号已用于另一项请求，请重新发起。');
        return snapshot(previous);
      }
      if (input.cwd && !(await stat(input.cwd)).isDirectory()) throw Error('所选工作目录无法使用。');
      const folder = join(root, base.id);
      const record: ExecutionPlanRun = { ...base, cwd:input.cwd ?? join(folder,'work'), requestedCwd:input.cwd,
        startedAt:new Date().toISOString(), status:'running', output:'' };
      const context = JSON.stringify({taskId:base.taskId, taskTitle:base.taskTitle, planId:base.planId,
        version:base.version, sha256:base.sha256, taskContext:input.taskContext ?? null});
      if (Buffer.byteLength(context) > maxContextBytes) throw Error('此次任务上下文过大。');
      const staging = await mkdtemp(join(root,'.prepare-'));
      try {
        await mkdir(join(staging,'script'), { mode:0o700 });
        if (!input.cwd) await mkdir(join(staging,'work'), { mode:0o700 });
        await writeFile(join(staging,'script',base.filename), input.script, { mode:0o400, flag:'wx' });
        await writeFile(join(staging,'task-context.json'), context, { mode:0o400, flag:'wx' });
        await writeFile(join(staging,'run.json'), JSON.stringify(record), { mode:0o600, flag:'wx' });
        await rename(staging,folder);
      } finally { await rm(staging, { recursive:true, force:true }); }
      records.set(base.id, record);
      try { launch(record); }
      catch {
        Object.assign(record,{status:'failed',finishedAt:new Date().toISOString(),error:'无法启动本机脚本进程。'});
        pendingWrites.add(record.id);
        await persist(record);
      }
      return snapshot(record);
    });
  }
  async function flush() {
    for (const id of pendingWrites) await persist(records.get(id)!);
  }
  return {
    start,
    activeCount: () => active.size,
    async list() {
      await ready();
      await flush();
      return [...records.values()].map(snapshot).sort((a,b) => b.startedAt.localeCompare(a.startedAt));
    },
    async cancel(id: string) {
      await ready();
      const flight = active.get(id);
      if (flight) { flight.stop('cancelled','已取消本次脚本执行。'); await flight.done; }
      const record = records.get(id);
      if (!record) throw Error('没有找到这次脚本执行。');
      return snapshot(record);
    },
    async stop() {
      closed = true;
      await changes;
      const flights = [...active.values()];
      for (const f of flights) f.stop('cancelled','追追后台已停止，执行已取消。');
      await Promise.all(flights.map(f => f.done));
      await flush();
    },
  };
}
