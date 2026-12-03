import { spawn, execFileSync } from 'node:child_process';
import { access, mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entry = resolve(root, 'task-dist/server.mjs');
const runtime = resolve(root, 'outputs/task-service');
const pidPath = resolve(runtime, 'server.pid.json');
const logPath = resolve(runtime, 'server.log');
const url = 'http://127.0.0.1:4320';
const wait = ms => new Promise(done => setTimeout(done, ms));

function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    throw new Error(`无法检查进程 ${pid} 是否存在（${error.code ?? '权限或系统错误'}）。不能确定服务状态，进程记录已保留。`);
  }
}

async function ownedPid() {
  let text;
  try { text = await readFile(pidPath, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`无法读取进程记录（${error.code ?? '读取错误'}）。记录已保留，未执行停止操作。`);
  }
  let saved;
  try { saved = JSON.parse(text); }
  catch { throw new Error('进程记录格式无效，无法安全确认进程归属。记录已保留，请检查后再操作。'); }
  if (!Number.isInteger(saved.pid) || saved.pid < 2 || saved.entry !== entry || saved.root !== root)
    throw new Error('进程记录与本安装目录不符，无法安全确认进程归属。记录已保留，未执行停止操作。');
  if (!processExists(saved.pid)) return null;
  let command;
  try {
    command = execFileSync('/bin/ps', ['-ww', '-p', String(saved.pid), '-o', 'stat=', '-o', 'command='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    // A process can exit between kill(0) and ps. Only ESRCH proves that it is gone.
    if (!processExists(saved.pid)) return null;
    throw new Error(`进程 ${saved.pid} 仍存在，但无法验证其归属（ps ${error.code ?? error.status ?? '检查失败'}）。进程记录已保留，请在有进程查看权限的终端重试。`);
  }
  // After SIGTERM the process may still have a PID while its command is already gone.
  if (/^\s*Z/.test(command)) return null;
  if (!command.includes(entry))
    throw new Error(`进程 ${saved.pid} 与本项目服务不符，可能已被其他进程使用。记录已保留，未发送停止信号。`);
  return saved.pid;
}

async function healthy() {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1500) });
    if (!response.ok) return false;
    const body = await response.json();
    return body.service === 'chasey-task-canvas';
  } catch { return false; }
}

function portUsed() {
  return new Promise((done, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: 4320 });
    const finish = value => { socket.destroy(); done(value); };
    socket.once('connect', () => finish(true));
    socket.once('error', error => {
      if (error.code === 'ECONNREFUSED') finish(false);
      else { socket.destroy(); reject(new Error(`无法检查 4320 端口（${error.code ?? '连接错误'}），不能确定服务状态。`)); }
    });
    socket.setTimeout(1500, () => { socket.destroy(); reject(new Error('检查 4320 端口超时，不能确定服务状态。')); });
  });
}

async function start() {
  const pid = await ownedPid();
  if (pid) {
    if (!(await healthy())) throw new Error('任务画布进程存在但未就绪，请先停止服务并检查日志。');
    console.log(`任务画布已在运行：${url}`);
    return;
  }
  if (await portUsed()) throw new Error('4320 端口已被占用，但没有可以验证的本项目进程记录。本启动器不会接管或停止未知进程。');
  try { await access(entry); await access(resolve(root, 'dist-tasks/tasks.html')); }
  catch { throw new Error('尚未完成构建。请先在项目目录运行 npm run build:tasks。'); }
  const log = await open(logPath, 'a', 0o600);
  const child = spawn(process.execPath, [entry], {
    cwd: root, detached: true, stdio: ['ignore', log.fd, log.fd],
    env: { ...process.env },
  });
  let failure;
  child.on('error', error => { failure = error; });
  child.unref();
  await log.close();
  if (child.pid) await writeFile(pidPath, JSON.stringify({ pid: child.pid, root, entry, startedAt: new Date().toISOString() }) + '\n', { mode: 0o600 });
  for (let attempt = 0; attempt < 40; attempt++) {
    await wait(200);
    if (failure) throw failure;
    if (child.exitCode !== null || !(await ownedPid())) break;
    if (await healthy()) { console.log(`任务画布已启动：${url}`); return; }
  }
  throw new Error(`任务画布未能启动，请查看日志：${logPath}`);
}

async function stop() {
  const pid = await ownedPid();
  if (!pid && await portUsed())
    throw new Error('4320 端口仍被占用，但没有可以验证的本项目进程。没有停止服务，进程记录已保留。');
  if (pid) {
    const response = await fetch(url + '/api/health', { signal: AbortSignal.timeout(1500) }).catch(() => null);
    if (response?.ok && (await response.json()).activeSetupRuns > 0)
      throw new Error('追追正在创建环境或复制应用，请等配置完成再停止后台。');
    // Signal only the process whose recorded executable path belongs to this checkout.
    process.kill(pid, 'SIGTERM');
    // macOS can clear argv before reaping the signalled process. Its PID is
    // sufficient for waiting; only ownedPid() above may authorize a signal.
    for (let attempt = 0; attempt < 60 && processExists(pid); attempt++) await wait(100);
    if (processExists(pid)) throw new Error('任务画布尚未退出，请稍后检查状态和日志。');
    const record = await readFile(pidPath, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (record && JSON.parse(record).pid !== pid) return;
  }
  await unlink(pidPath).catch(error => { if (error.code !== 'ENOENT') throw error; });
  console.log('任务画布已停止，任务数据和执行文件仍然保留。');
}

const action = process.argv[2] ?? 'status';
try {
  await mkdir(runtime, { recursive: true, mode: 0o700 });
  if (action === 'start') await start();
  else if (action === 'stop') await stop();
  else if (action === 'status') {
    const pid = await ownedPid();
    if (pid) console.log(await healthy() ? `任务画布运行正常：${url}` : `任务画布进程 ${pid} 仍存在，但健康检查未通过，暂不能确认服务可用。`);
    else console.log(await portUsed() ? '4320 端口有服务运行，但没有可验证的本项目进程记录，无法确认其归属。' : '任务画布没有已记录的运行进程，4320 端口未监听。');
    console.log(`日志：${logPath}`);
  } else throw new Error('用法：node scripts/task-service.mjs start|stop|status');
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
