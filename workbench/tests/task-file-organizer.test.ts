// @vitest-environment node
import { mkdtemp, mkdir, writeFile, readFile, readdir, symlink, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { fileOrganizer } from '../task-server/file-organizer';
import { fileTransport, type FileTransport } from '../task-server/file-transport';
import { adviceDraft, splitAdvice, type FolderRef } from '../src/tasks/file-plan';

let base: string, from: FolderRef, alias: FolderRef, to: FolderRef;
let stores: ReturnType<typeof fileOrganizer>, io: FileTransport;
const name = "O'UT CAR";
beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'chasey-file-test-'));
  from = { host: 'fixture-a', path: join(base, 'left') };
  alias = { host: 'fixture-b', path: join(base, 'mounted') };
  to = { host: 'fixture-c', path: join(base, 'right') };
  await mkdir(from.path); await mkdir(to.path); await symlink(from.path, alias.path);
  await writeFile(join(from.path, name), Buffer.from([0, 1, 255]));
  const real = fileTransport(() => undefined);
  const local = (ref: FolderRef) => ({ ...ref, host: 'local' });
  io = {
    command: (ref, op, params) => real.command(local(ref), op, params),
    transfer: (a, p, b, q) => real.transfer(local(a), p, local(b), q),
  };
  const locations = async () => Promise.all([from, alias, to].map(async r => ({ ...r, savedAt: '', files: await readdir(r.path) })));
  stores = fileOrganizer(base, locations, io);
});
afterEach(async () => { await rm(base, { recursive: true, force: true }); });

test('only a live shared directory merges, even when copies have identical contents', async () => {
  await writeFile(join(to.path, name), Buffer.from([0, 1, 255]));
  await expect(stores.verify({ first: from, second: to })).rejects.toThrow('相同标记');
  expect((await stores.index()).groups).toHaveLength(0);
  expect((await stores.verify({ first: from, second: alias })).groups[0].members).toEqual([from, alias]);
  expect(await readdir(from.path)).toEqual([name]);
  await expect(stores.preview([{ kind:'copy', from, name, to: alias }])).rejects.toThrow('同一个');
  expect((await stores.ungroup(alias)).groups).toHaveLength(0);
  await expect(stores.preview([{ kind:'copy', from, name, to }])).rejects.toThrow('目标已存在');
});
test('preview, supersede, confirm, and keep recoverable originals for move and delete', async () => {
  await writeFile(join(from.path, 'old'), 'old');
  await writeFile(join(from.path, 'keep'), 'keep');
  const first = await stores.preview([{ kind:'delete', from, name:'keep' }]);
  const plan = await stores.preview([{ kind:'move', from, name, to, targetName:'new' }, { kind:'delete', from, name:'old' }, { kind:'copy', from, name:'keep', to }]);
  expect(await readdir(to.path)).toEqual([]);
  await expect(stores.execute(first.token)).rejects.toThrow('失效');
  const receipt = await stores.execute(plan.token);
  expect(receipt.state).toBe('completed');
  expect(await readFile(join(to.path, 'new'))).toEqual(Buffer.from([0, 1, 255]));
  expect(await readFile(join(to.path, 'keep'), 'utf8')).toBe('keep');
  expect(await readFile(join(from.path, plan.rows[0].recovery!, name))).toEqual(Buffer.from([0, 1, 255]));
  expect(await readFile(join(from.path, plan.rows[1].recovery!, 'old'), 'utf8')).toBe('old');
  expect(await readFile(join(from.path,'keep'), 'utf8')).toBe('keep');
  expect(await stores.execute(plan.token)).toEqual(receipt);
  const second = await stores.preview([{kind:'copy', from, name:'keep', to, targetName:'another'}]);
  await stores.execute(second.token);
  expect((await stores.history()).map(r => r.token)).toEqual([second.token, plan.token]);
  expect((await stores.history())[1].lines[1]).toContain(plan.rows[1].recovery);
});
test('stale later rows stop the whole batch before the first write, and unindexed paths and symlinks are refused', async () => {
  await writeFile(join(from.path,'pending'), 'a');
  const plan = await stores.preview([{ kind:'copy', from, name, to }, { kind:'delete', from, name:'pending' }]);
  await writeFile(join(from.path,'pending'), 'changed');
  expect((await stores.execute(plan.token)).state).toBe('failed');
  expect(await readdir(to.path)).toEqual([]);
  await symlink(join(from.path,name), join(from.path,'link'));
  await expect(stores.preview([{ kind:'move', from, name:'link', to }])).rejects.toThrow();
  await expect(stores.preview([{ kind:'delete', from: { ...from, path:base }, name }])).rejects.toThrow();
  await expect(stores.preview([{ kind:'delete', from, name:'../escape' }])).rejects.toThrow();
});
test('confirm never overwrites a new destination or removes the source after transfer failure', async () => {
  let plan = await stores.preview([{ kind:'move', from, name, to }]);
  await writeFile(join(to.path,name),'concurrent writer');
  expect((await stores.execute(plan.token)).state).toBe('failed');
  expect(await readFile(join(to.path,name),'utf8')).toBe('concurrent writer');
  plan = await stores.preview([{ kind:'move', from, name, to, targetName:'new' }]);
  io.transfer = async () => { throw new Error('网络中断'); };
  expect((await stores.execute(plan.token)).state).toBe('failed');
  expect(await readdir(from.path)).toEqual([name]);
});
test('only known AI suggestions become editable drafts, leaving unknown destinations for the user', () => {
  const result = splitAdvice('说明\n```chasey-plan\n[{"kind":"move","name":"OUTCAR","targetDirectory":"other"},{"kind":"delete","name":"invented"}]\n```');
  const listing = { path:'/work', entries:[{ kind:'file' as const, name:'OUTCAR', bytes:1, modified:1 }], savedAt:'', truncated:false };
  expect(result.text).toBe('说明');
  expect(adviceDraft(result.suggestions, 'h', listing, [listing])).toEqual([{kind:'move',name:'OUTCAR',from:{host:'h',path:'/work'}}]);
});
