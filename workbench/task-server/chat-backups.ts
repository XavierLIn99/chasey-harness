import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, open, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { ChatSource, WorkflowSession } from '../src/tasks/workflow-library.js';

const exec = promisify(execFile);
const families = ['codex', 'openclaw'] as const;
const idPattern = /^backup\/(codex|openclaw)\/([0-9a-f]{64})$/;
const metadata = z.object({
  sessionId: z.string().max(400).optional(),
  name: z.string().min(1).max(320),
  bytes: z.number().int().nonnegative(),
  modifiedAt: z.string().refine(value => Number.isFinite(Date.parse(value))),
  messageCount: z.number().int().positive(),
});
const count = z.number().int().nonnegative();
const importResult = z.object({ imported: count, duplicates: count, skipped: count, messages: count }).passthrough();
const inputSchema = z.object({ source: z.enum(families), path: z.string().trim().min(1).max(4096) }).strict();
const worker = fileURLToPath(new URL('../scripts/chat-backup-reader.py', import.meta.url));

export function chatBackups(dataDir: string, home: string) {
  const root = join(dataDir, 'chat-backups');
  const cache = new Map<string, WorkflowSession>();
  let importing = false;

  async function location(id: string) {
    const match = idPattern.exec(id);
    if (!match) throw Error('备份会话标识无效。');
    const source = match[1] as ChatSource;
    const folder = join(root, source, match[2]);
    if (await realpath(folder) !== join(await realpath(dataDir), 'chat-backups', source, match[2]))
      throw Error('备份会话位置已改变，请重新导入。');
    return { folder, source };
  }

  async function session(id: string): Promise<WorkflowSession> {
    const cached = cache.get(id);
    if (cached) return cached;
    const { folder, source } = await location(id);
    const handle = await open(join(folder, 'meta.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 64 * 1024) throw Error('无法读取备份会话索引。');
      const meta = metadata.parse(JSON.parse(await handle.readFile('utf8')));
      const row: WorkflowSession = { ...meta, id, source, origin: 'backup', modifiedAt: new Date(meta.modifiedAt).toISOString() };
      cache.set(id, row);
      return row;
    } finally { await handle.close(); }
  }

  async function list(filter?: ChatSource) {
    const rows: WorkflowSession[] = [];
    for (const source of filter ? [filter] : families) {
      const dirs = await readdir(join(root, source), { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return [];
        throw e;
      });
      const ids = dirs.filter(d => d.isDirectory() && /^[0-9a-f]{64}$/.test(d.name)).map(d => 'backup/' + source + '/' + d.name);
      for (let i = 0; i < ids.length; i += 40)
        rows.push(...await Promise.all(ids.slice(i, i + 40).map(session)));
    }
    return rows;
  }

  async function importFrom(input: unknown) {
    const { source, path } = inputSchema.parse(input);
    const selected = path.startsWith('~/') ? join(home, path.slice(2)) : path;
    if (!isAbsolute(selected) || selected.includes('\0')) throw Error('请输入本机备份文件夹或文件的完整路径。');
    if (importing) throw Error('已有一份备份正在导入，请稍后再试。');
    importing = true;
    try {
      const python = await access('/opt/homebrew/bin/python3', constants.X_OK).then(() => '/opt/homebrew/bin/python3', () => '/usr/bin/python3');
      const result = await exec(python, ['-I', worker, '--source', source, '--path', resolve(selected), '--dest', root],
        { encoding: 'utf8', maxBuffer: 256 * 1024, timeout: 30 * 60 * 1000 }).catch((e: {stdout?: string}) => {
        // Only the worker's structured errors are safe to display; diagnostics can contain private paths or data.
        let output;
        try { output = JSON.parse(e.stdout ?? ''); } catch { /* Malformed output or interrupted worker. */ }
        throw Error(typeof output?.error === 'string' ? output.error.slice(0, 300) : '备份读取未完成。请检查路径、归档格式和可用磁盘空间，再次导入会跳过已保存的对话。');
      });
      const report = JSON.parse(result.stdout);
      if (typeof report.error === 'string') throw Error(report.error.slice(0, 300));
      return importResult.parse(report);
    } finally { importing = false; }
  }

  return { list, session, location, importFrom };
}
