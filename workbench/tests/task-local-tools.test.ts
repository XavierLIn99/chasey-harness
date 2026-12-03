import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { localToolSchema } from '../src/tasks/local-tools';
import { localToolsStore } from '../task-server/local-tools';

let directory: string;
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'chasey-local-tools-')); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });
const app = { id: 'viewer', kind: 'app', name: '结构可视化', path: '/Applications/My Viewer.app' };

it('starts empty and off without writing, hides settings from agents when switched off, and restores them after restart', async () => {
  const store = localToolsStore(directory);
  expect(await store.settings()).toEqual({ enabled: false, tools: [] });
  await expect(store.upsert(app)).rejects.toThrow('启用');
  expect(await readdir(directory)).toEqual([]);
  await store.setEnabled(true);
  await store.upsert(app);
  expect(await store.agentView()).toEqual({ enabled: true, tools: [app] });
  expect((await stat(join(directory, 'local-tools.json'))).mode & 0o777).toBe(0o600);
  await store.setEnabled(false);
  const restarted = localToolsStore(directory);
  expect(await restarted.settings()).toEqual({ enabled: false, tools: [app] });
  expect(await restarted.agentView()).toEqual({ enabled: false, tools: [] });
  await expect(restarted.remove(app.id)).rejects.toThrow('启用');
  await expect(restarted.check(app.id)).rejects.toThrow('启用');
  await restarted.setEnabled(true);
  expect(await restarted.agentView()).toEqual({ enabled: true, tools: [app] });
});

it('preserves concurrent edits and supports retries of updates and removals', async () => {
  const store = localToolsStore(directory);
  const library = { id: 'materials', name: '材料分析', kind: 'python', path: '/opt/env/bin/python', module: 'pymatgen' };
  await store.setEnabled(true);
  await Promise.all([store.upsert(app), store.upsert(library)]);
  const changed = { ...app, name: '我的软件' };
  await Promise.all([store.upsert(changed), store.upsert(changed)]);
  expect((await store.settings()).tools).toEqual([changed, library]);
  await expect(store.upsert({ ...library, module: 'a.b' })).rejects.toThrow('顶层');
  await store.remove(app.id);
  expect((await store.remove(app.id)).tools).toEqual([library]);
  await expect(store.check(app.id)).rejects.toThrow('找不到');
  const file = join(directory, 'local-tools.json');
  await writeFile(file, 'broken data');
  await expect(store.setEnabled(false)).rejects.toThrow('无法读取');
  expect(await readFile(file, 'utf8')).toBe('broken data');
});

it('accepts explicit platform paths and refuses command fields, relative paths and invalid module names', () => {
  expect(localToolSchema.safeParse({ ...app, path: 'C:\\Apps\\viewer.exe' }).success).toBe(true);
  for (const invalid of [
    { ...app, path: '~/Viewer.app' }, { ...app, path: 'a/Viewer.app' }, { ...app, path: '/bin/a\nx' },
    { ...app, module: 'ovito' }, { ...app, command: 'launch viewer' }, { ...app, id: '../x' },
    { ...app, kind: 'python' }, { ...app, kind: 'python', module: 'ase;print(2)' },
  ]) expect(localToolSchema.safeParse(invalid).success).toBe(false);
});

it('checks app bundles and executable files without launching them', async () => {
  const store = localToolsStore(directory);
  await store.setEnabled(true);
  const bundle = join(directory, 'Sample Viewer.app');
  await store.upsert({ ...app, path: bundle });
  expect((await store.check(app.id)).ok).toBe(false);
  await mkdir(join(bundle, 'Contents'), { recursive: true });
  expect((await store.check(app.id)).ok).toBe(false);
  await writeFile(join(bundle, 'Contents', 'Info.plist'), '<plist/>');
  expect((await store.check(app.id)).ok).toBe(true);
  const standalone = join(directory, 'viewer-script');
  const marker = join(directory, 'invoked');
  await writeFile(standalone, '#!/bin/sh\ntouch "' + marker + '"\n', { mode: 0o700 });
  await store.upsert({ ...app, path: standalone });
  expect((await store.check(app.id)).ok).toBe(true);
  await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' });
});

const python = spawnSync('python3', ['-I', '-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' });
it.skipIf(python.status !== 0)('checks the specified interpreter and reports both present and absent Python modules', async () => {
  const store = localToolsStore(directory);
  const library = { id: 'analysis', name: '实验环境', kind: 'python', module: 'json', path: python.stdout.trim() };
  await store.setEnabled(true);
  await store.upsert(library);
  expect(await store.check(library.id)).toMatchObject({ ok: true, message: expect.stringContaining('已找到 json') });
  await store.upsert({ ...library, module: 'chasey_absent_lib_724035' });
  expect(await store.check(library.id)).toMatchObject({ ok: false, message: expect.stringContaining('未找到') });
});
