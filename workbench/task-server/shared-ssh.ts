import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import { isHostAlias } from './ssh-config.js';
import type { SshSharingState } from '../src/tasks/clusters.js';

const exec = promisify(execFile);
type SshCommand = (args: string[], signal?: AbortSignal, timeout?: number) => Promise<string>;
const ssh: SshCommand = async (args, signal, timeout = 4000) => (await exec('/usr/bin/ssh', args, { signal, timeout, maxBuffer: 256 * 1024 })).stdout;

// Let OpenSSH expand Host/Match/Include, jump hosts, usernames and hashed paths.
export async function sharedSsh(id: string, signal?: AbortSignal, run = ssh): Promise<{ state: SshSharingState; path?: string }> {
  if (!isHostAlias(id)) throw new Error('请选择有效的主机别名。');
  try {
    const config = await run(['-G', id], signal);
    const value = (key: string) => config.split('\n').find(line => line.startsWith(key + ' '))?.slice(key.length + 1).trim();
    const path = value('controlpath');
    if (!path || !isAbsolute(path)) return { state: 'unconfigured' };
    try {
      // A control check talks only to the local socket, even if the server is offline.
      await run(['-F', '/dev/null', '-S', path, '-O', 'check', 'localhost'], signal);
      return { state: 'ready', path };
    } catch { signal?.throwIfAborted(); }
    if (['no', 'false'].includes(value('controlpersist') ?? 'no') || !['auto', 'autoask', 'ask', 'true', 'yes'].includes(value('controlmaster') ?? '')) return { state: 'unconfigured' };
    return { state: 'idle', path };
  } catch (e) { signal?.throwIfAborted(); return { state: 'unknown' }; }
}

export function sharedConnection(path: string, run = ssh) {
  return {
    controlPath: path,
    async ping(signal: AbortSignal) {
      await run(['-F', '/dev/null', '-S', path, '-T', '-n', '-o', 'BatchMode=yes', '-o', 'ProxyCommand=/usr/bin/false', 'localhost', 'true'], signal, 30000);
    },
    // This master belongs to the local SSH account. Detaching must not close other clients.
    close: async () => {},
  };
}
