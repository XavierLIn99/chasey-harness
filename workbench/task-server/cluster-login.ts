import { execFile } from 'node:child_process';
import { lstat, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { sharedConnection, sharedSsh } from './shared-ssh.js';
import { isHostAlias } from './ssh-config.js';

const exec = promisify(execFile);
export interface LoginConnection { controlPath: string; ping: (signal: AbortSignal) => Promise<void>; close: () => Promise<void> }
export type ClusterLogin = (id: string, signal: AbortSignal) => Promise<LoginConnection>;

async function openTerminal(path: string) {
  if (process.platform !== 'darwin') throw new Error('此版本的交互登录需要 macOS 终端。');
  try { await exec('/usr/bin/open', ['-a', 'Terminal', path], { timeout: 10000 }); }
  catch { throw new Error('未能打开 macOS 终端，请重试。'); }
}
const quote = (arg: string) => "'" + arg.replaceAll("'", "'\\''") + "'";

export async function terminalLogin(id: string, signal: AbortSignal, launch = openTerminal, inspectShared = sharedSsh): Promise<LoginConnection> {
  if (!isHostAlias(id)) throw new Error('请选择有效的 SSH 主机。');
  signal.throwIfAborted();
  const shared = await inspectShared(id, signal);
  if (shared.state === 'ready' && shared.path) return sharedConnection(shared.path);
  if (shared.state === 'unknown') throw new Error('无法读取这台主机的 SSH 配置，请在终端检查 ssh -G ' + id + '。');
  const useShared = shared.state === 'idle' && !!shared.path;
  // A short private path fits macOS Unix sockets. %C also ties reuse to the resolved destination.
  const dir = await mkdtemp('/tmp/chasey-login-');
  const controlPath = join(dir, 'cm-%C');
  const result = join(dir, 'result');
  const script = join(dir, '登录主机.command');
  let cleanup: Promise<void> | undefined;
  function close() {
    return cleanup ??= (async () => {
      for (const name of await readdir(dir)) {
        const path = join(dir, name);
        if (!name.startsWith('cm-') || !(await lstat(path).catch(() => null))?.isSocket()) continue;
        await exec('/usr/bin/ssh', ['-F', '/dev/null', '-S', path, '-O', 'exit', 'localhost'], { timeout: 2500 }).catch(() => {});
      }
      await rm(dir, { recursive: true, force: true });
    })();
  }
  try {
    const helper = fileURLToPath(new URL('../scripts/cluster-terminal-login.mjs', import.meta.url));
    const command = [process.execPath, helper, id, dir, useShared ? 'shared' : 'private'].map(quote).join(' ');
    await writeFile(script, '#!/bin/sh\nexec ' + command + '\n', { mode: 0o700, flag: 'wx' });
    signal.throwIfAborted();
    await launch(script);
    const deadline = Date.now() + 180000;
    while (Date.now() < deadline) {
      signal.throwIfAborted();
      const code = await readFile(result, 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
      if (code !== null) {
        if (code.trim() !== '0') throw new Error('登录未完成，请查看终端中的 SSH 提示后重试。');
        if (useShared) {
          const current = await inspectShared(id, signal);
          if (current.state !== 'ready' || current.path !== shared.path)
            throw new Error('SSH 登录已结束，但共享会话未就绪。请检查 ControlPath 的父目录和 ControlPersist 后重试。');
          await close();
          return sharedConnection(current.path!);
        }
        await rm(script);
        await rm(result);
        async function ping(signal: AbortSignal) {
          // Address only the already-authenticated private socket. A missing master must never initiate login.
          const name = (await readdir(dir)).find(entry => entry.startsWith('cm-'));
          if (!name) throw new Error('连接已结束。');
          await exec('/usr/bin/ssh', ['-F', '/dev/null', '-S', join(dir, name), '-T', '-n', '-o', 'BatchMode=yes',
            '-o', 'ProxyCommand=/usr/bin/false', 'localhost', 'true'], { signal, timeout: 12000, maxBuffer: 8192 });
        }
        return { controlPath, ping, close };
      }
      await delay(500, undefined, { signal });
    }
    throw new Error('等待终端登录已超时。请结束原登录提示，再点「连入主机」。');
  } catch (error) {
    await close();
    throw error;
  }
}
