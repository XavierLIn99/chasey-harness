import { mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createProjectEnvironmentManager } from '../task-server/project-environments';
import type { EnvironmentInput } from '../src/tasks/project-setup';

let root: string, input: EnvironmentInput;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'chasey project env-'));
  const directory = join(root, 'project with spaces');
  const executable = join(root, 'installation with spaces');
  await mkdir(directory);
  await writeFile(executable, '', { mode: 0o700 });
  input = { directory, executable, name: '.chasey-env', kind: 'venv', packages: ['ASE', 'numpy==2.2.0'] };
});
afterEach(async () => { vi.unstubAllEnvs(); vi.restoreAllMocks(); await rm(root, { force: true, recursive: true }); });

it.each(['venv', 'conda'] as const)('previews without writing, then runs %s and pip only inside the created prefix', async kind => {
  input.kind = kind;
  vi.stubEnv('PIP_TARGET', join(root, 'outside'));
  const runner = vi.fn(async (_file: string, args: string[], _options: {env:NodeJS.ProcessEnv}) =>
    args.includes('INDEX_URL') ? '{"FIND_LINKS":"/local/wheels","TARGET":"/redirect"}' : args.includes('-c') ? plan.target : '');
  vi.stubEnv('PIP_FIND_LINKS', undefined);
  const manager = createProjectEnvironmentManager(runner);
  const plan = await manager.preview(input);
  expect(await readdir(input.directory)).toEqual([]);
  expect(runner).not.toHaveBeenCalled();
  const [started, retry] = await Promise.all([manager.start(plan.id), manager.start(plan.id)]);
  expect(retry.id).toBe(started.id);
  expect(started.status).toBe('running');
  await vi.waitFor(() => expect(manager.get(started.id)?.status).toBe('succeeded'));
  const job = manager.get(started.id)!;
  expect(job.interpreter).toContain(plan.target);
  const [[creator, createArgs], [verifier, verifyArgs], [sourceReader], [installer, pipArgs, pipOptions]] = runner.mock.calls;
  expect(creator).toBe(input.executable);
  expect(createArgs).toContain(plan.target);
  expect(createArgs).toContain(kind === 'venv' ? 'venv' : '--prefix');
  expect(verifier).toBe(job.interpreter);
  expect(sourceReader).toBe(job.interpreter);
  expect(verifyArgs.slice(0,2)).toEqual(['-I','-c']);
  expect(installer).toBe(job.interpreter);
  expect(pipArgs).toEqual(expect.arrayContaining(['-m','pip','install','--prefix',plan.target,'ASE','numpy==2.2.0']));
  expect(pipOptions.env.PIP_TARGET).toBeUndefined();
  expect(pipOptions.env.PIP_FIND_LINKS).toBe('/local/wheels');
  expect(manager.activeCount()).toBe(0);
  await expect(manager.start(plan.id)).resolves.toMatchObject({id: started.id, status:'succeeded'});
});

it('rejects package commands, unsafe names and non-project paths before creation', async () => {
  const manager = createProjectEnvironmentManager(vi.fn());
  for (const name of ['..','../shared','foo/bar','a b','-n']) {
    await expect(manager.preview({...input, name})).rejects.toThrow();
  }
  for (const spec of ['--user', 'git+https://host/lib', 'numpy ; touch x', 'numpy==*', 'numpy>=1', 'foo==1==2']) {
    await expect(manager.preview({...input, packages:[spec]})).rejects.toThrow();
  }
  await expect(manager.preview({...input, directory: 'relative'})).rejects.toThrow();
  await expect(manager.preview({...input, directory: input.executable!})).rejects.toThrow('文件夹');
});

it('preserves existing directories and broken symlinks and rejects replaced directories and stale previews', async () => {
  const run = vi.fn();
  const manager = createProjectEnvironmentManager(run);
  const plan = await manager.preview(input);
  await mkdir(plan.target);
  await writeFile(join(plan.target, 'keep'), 'keep');
  await expect(manager.start(plan.id)).rejects.toThrow('已存在');
  expect(await readFile(join(plan.target, 'keep'),'utf8')).toBe('keep');
  await symlink(join(root, 'no-such-file'), join(input.directory,'link'));
  await expect(manager.preview({...input,name:'link'})).rejects.toThrow('已存在');
  const changed = await manager.preview({...input,name:'new'});
  await rename(input.directory, join(root,'original'));
  await mkdir(input.directory);
  await expect(manager.start(changed.id)).rejects.toThrow('发生变化');
  const expired = await manager.preview(input);
  const later = Date.now() + 24 * 60 * 60_000;
  vi.spyOn(Date, 'now').mockReturnValue(later);
  await expect(manager.start(expired.id)).rejects.toThrow('过期');
  expect(run).not.toHaveBeenCalled();
  expect(await readdir(input.directory)).toEqual([]);
});

it('reserves a target exactly once, refuses a wrong prefix, and retains the failed directory', async () => {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const runner = vi.fn(async (_file: string, args: string[]) => {
    if (args.includes('-c')) return root;
    await hold;
    return '';
  });
  const manager = createProjectEnvironmentManager(runner);
  const plans = await Promise.all([manager.preview(input), manager.preview(input)]);
  const attempts = await Promise.allSettled(plans.map(plan => manager.start(plan.id)));
  expect(attempts.map(item => item.status).sort()).toEqual(['fulfilled','rejected']);
  const success = attempts.find(item => item.status === 'fulfilled')!;
  if (success.status !== 'fulfilled') throw Error('No run');
  expect(manager.activeCount()).toBe(1);
  release();
  await vi.waitFor(() => expect(manager.get(success.value.id)?.status).toBe('failed'));
  expect(manager.get(success.value.id)?.error).toContain('目标文件夹');
  expect(runner.mock.calls).toHaveLength(2);
  await expect(manager.preview(input)).rejects.toThrow('目标已存在');
  await expect(manager.preview({...input,name:'.retry'})).resolves.toHaveProperty('kind','venv');
});
