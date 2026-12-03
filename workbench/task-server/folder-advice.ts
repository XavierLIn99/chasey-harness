import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { folderAdvicePrompt, type FolderAdvice, type FolderAdviceState } from '../src/tasks/storage.js';
import { codexText } from './codex-text.js';

async function runFolderCodex(executable: string, tree: string, signal: AbortSignal) {
  try {
    return await codexText(executable, folderAdvicePrompt(tree), signal);
  } catch (error) {
    const cause = error as { killed?: boolean; stderr?: string };
    if (cause.killed) throw new Error('生成建议超时，请稍后重试。');
    const detail = cause.stderr?.split('\n').filter(line => /error|failed|quota|limit/i.test(line)).pop();
    throw new Error('Codex 未能完成分析。' + (detail ? detail.slice(0, 240) : '请检查登录和网络后重试。'));
  }
}

export function folderAdviceStore(dataDir: string) {
  const jobs = new Map<string, AbortController>();
  const errors = new Map<string, string>();
  function filename(host: string, path: string) {
    const key = createHash('sha256').update(JSON.stringify([host, path])).digest('hex');
    return join(dataDir, 'folder-advice-' + key + '.json');
  }
  async function status(file: string): Promise<FolderAdviceState> {
    let advice: FolderAdvice | null = null;
    try { advice = JSON.parse(await readFile(file, 'utf8')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    return { advice, running: jobs.has(file), error: errors.get(file) };
  }
  async function save(file: string, assistant: string, tree: string, text: string) {
    if (!text.trim() || text.length > 80000) throw new Error('建议正文须为 1 至 80000 字符。');
    const advice: FolderAdvice = { assistant, tree, text: text.trim(), savedAt: new Date().toISOString() };
    const temp = file + '.' + randomUUID();
    try { await writeFile(temp, JSON.stringify(advice), { mode: 0o600 }); await rename(temp, file); }
    finally { await rm(temp, { force: true }); }
    errors.delete(file);
    return advice;
  }
  function start(file: string, tree: string, executable: string) {
    if (jobs.has(file)) return;
    const controller = new AbortController();
    jobs.set(file, controller); errors.delete(file);
    void runFolderCodex(executable, tree, controller.signal)
      .then(text => save(file, 'Codex', tree, text))
      .catch(e => { errors.set(file, e.message); })
      .finally(() => jobs.delete(file));
  }
  return { filename, status, start, save, isRunning: (file: string) => jobs.has(file), stop: () => { for (const job of jobs.values()) job.abort(); } };
}
