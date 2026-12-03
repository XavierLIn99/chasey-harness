import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { readFileSync } from 'node:fs';
import { isHostAlias } from './ssh-config.js';
import type { FolderRef } from '../src/tasks/file-plan.js';

const worker = readFileSync(new URL('../scripts/folder-file-worker.py', import.meta.url), 'utf8');
const exec = promisify(execFile);
const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
export type Params = Record<string, unknown>;
export interface FileTransport {
  command(ref: FolderRef, op: string, params: Params): Promise<any>;
  transfer(from: FolderRef, source: Params, to: FolderRef, target: Params): Promise<void>;
}
export function fileTransport(socket: (host: string) => string | undefined): FileTransport {
  function invocation(ref: FolderRef, op: string, params: Params) {
    const args = ['-I', '-c', worker, Buffer.from(JSON.stringify({ ...params, op, path: ref.path })).toString('base64')];
    if (ref.host === 'local') return { exe: '/usr/bin/python3', args };
    if (!isHostAlias(ref.host)) throw new Error('主机别名无效。');
    const path = socket(ref.host);
    return { exe: '/usr/bin/ssh', args: [...(path ? ['-S', path] : []), '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
      '-o', 'StrictHostKeyChecking=yes', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', ref.host, 'python3 ' + args.map(quote).join(' ')] };
  }
  return {
    async command(ref, op, params) {
      const { exe, args } = invocation(ref, op, params);
      try { return JSON.parse((await exec(exe, args, { timeout: 600000, maxBuffer: 65536 })).stdout); }
      catch (e) { throw new Error(ref.host + ' · ' + ((e as {stderr?: string}).stderr?.trim().split('\n').pop() || '目录操作未完成。')); }
    },
    async transfer(from, source, to, target) {
      function start(ref: FolderRef, op: string, params: Params) {
        const { exe, args } = invocation(ref, op, params);
        const child = spawn(exe, args, { stdio: 'pipe', timeout: 3600000 });
        let error = '';
        child.stderr.on('data', data => { error = (error + data).slice(-1000); });
        const done = new Promise<void>((resolve, reject) => {
          child.once('error', reject);
          child.once('close', code => code === 0 ? resolve() : reject(new Error(ref.host + ' · ' + (error.trim().split('\n').pop() || '传输中断'))));
        });
        return { child, done };
      }
      const reader = start(from, 'stream', source);
      const writer = start(to, 'receive', target);
      reader.child.stdin.end(); writer.child.stdout.resume();
      try { await Promise.all([reader.done, writer.done, pipeline(reader.child.stdout, writer.child.stdin)]); }
      finally { reader.child.kill(); writer.child.kill(); }
    },
  };
}
