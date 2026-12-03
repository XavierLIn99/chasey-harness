import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** Run a text-only request in a fresh directory, with the local Codex account. */
export async function codexText(executable: string, prompt: string, signal: AbortSignal, schema?: object) {
  const cwd = await mkdtemp(join(tmpdir(), 'chasey-text-'));
  try {
    const output = join(cwd, 'answer.txt');
    const args = ['exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config',
      '--sandbox', 'read-only', '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'apps',
      '--disable', 'plugins', '-c', 'web_search="disabled"', '-c', 'approval_policy="never"', '-C', cwd];
    if (schema) {
      const file = join(cwd, 'response-schema.json');
      await writeFile(file, JSON.stringify(schema), { mode: 0o600 });
      args.push('--output-schema', file);
    }
    const child = exec(executable, [...args, '-o', output, '-'], { cwd, signal, timeout: 180000, maxBuffer: 1024 * 1024 });
    child.child.stdin?.on('error', () => {});
    child.child.stdin?.end(prompt);
    await child;
    return (await readFile(output, 'utf8')).trim();
  } finally { await rm(cwd, { recursive: true, force: true }); }
}
