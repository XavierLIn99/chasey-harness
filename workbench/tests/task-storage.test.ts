import { expect, test } from 'vitest';
import { mkdtemp, mkdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { archerStorage, directoryCommand, directoryStorage, readLocalDirectory, savedDirectoryHosts } from '../task-server/archer-storage';

test('list one directory including quoted paths, reopen offline and preserve it on failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archer-storage-test-'));
  try {
    const directory = join(root, "test ' with spaces");
    await mkdir(directory);
    await writeFile(join(directory, 'OUTCAR'), 'sample');
    await mkdir(join(directory, '01'));
    await symlink('/nonexistent', join(directory, 'link'));
    const scan = async (path: string) => {
      const { stdout } = await promisify(execFile)('/bin/sh', ['-c', directoryCommand(path)]);
      return JSON.parse(stdout);
    };
    const store = archerStorage(root, scan);
    await expect(store.refresh('relative')).rejects.toThrow();
    const [saved] = await store.refresh(directory);
    expect(saved.entries.map(item => [item.name, item.kind])).toEqual([['01','directory'], ['OUTCAR','file'], ['link','link']]);
    expect(saved.entries[1].bytes).toBe(6);
    await store.refresh(directory);
    const offline = archerStorage(root, async () => { throw Error('offline'); });
    await expect(offline.refresh(directory)).rejects.toThrow('offline');
    const snapshots = await offline.saved();
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0].entries).toEqual(saved.entries);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('local folders and remote histories stay separate and legacy ARCHER2 listings reopen', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chasey-folders-'));
  try {
    const directory = join(root, "folder ' with spaces");
    await mkdir(directory);
    await mkdir(join(directory, 'child'));
    await writeFile(join(directory, 'OUTCAR'), 'data');
    await symlink('/nonexistent', join(directory, 'link'));
    const local = directoryStorage(root, 'local', readLocalDirectory);
    const [listing] = await local.refresh(directory);
    expect(listing.entries.map(entry => entry.kind)).toEqual(['directory', 'link', 'file']);
    const scan = async () => ({ entries: [], truncated: false });
    await archerStorage(root, scan).refresh('/work/C1');
    const remote = directoryStorage(root, 'oasis3', scan);
    await remote.refresh('/work/C1');
    expect((await directoryStorage(root, 'archer2', scan).saved())[0].path).toBe('/work/C1');
    expect((await local.saved())[0].path).toBe(directory);
    expect(await savedDirectoryHosts(root)).toEqual(expect.arrayContaining(['archer2', 'oasis3', 'local']));
    expect(() => directoryStorage(root, '../bad', scan)).toThrow();
    await expect(local.refresh('/missing-folder-for-chasey-test')).rejects.toThrow();
    expect(await local.saved()).toEqual([listing]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('discovers and registers the remote login home from one bounded scan, even with concurrent requests', async () => {
  const data = await mkdtemp(join(tmpdir(), 'chasey-host-home-'));
  try {
    const account = join(data, "用户's directory");
    const login = join(data, 'login');
    await mkdir(join(account, 'GO'), {recursive:true});
    await writeFile(join(account, 'energy.dat'), '1.0');
    await symlink(account, login);
    const scan = async () => ({entries:[], truncated:false});
    let homeReads = 0;
    const scanHome = async () => {
      homeReads++;
      const {stdout} = await promisify(execFile)('/bin/sh', ['-c', directoryCommand()], {
        cwd: data, env: {...process.env, HOME: login}, // Simulate this remote account's login environment.
      });
      return JSON.parse(stdout);
    };
    const store = directoryStorage(data, 'kathleen', scan, scanHome);
    await store.refresh('/work/earlier');
    const [[home], [concurrent]] = await Promise.all([store.refreshHome(), store.refreshHome()]);
    expect(homeReads).toBe(1);
    expect(home).toEqual(concurrent);
    expect(home.path).toBe(await realpath(account));
    expect(home.entries.map(item => item.name)).toEqual(['GO', 'energy.dat']);
    expect((await store.saved()).map(item => item.path)).toEqual([home.path, '/work/earlier']);
    const unreachable = directoryStorage(data, 'kathleen', scan, async () => { throw Error('offline'); });
    await expect(unreachable.refreshHome()).rejects.toThrow('offline');
    expect((await unreachable.treeSnapshots(home.path))[0]).toEqual(home);
    const invalidHome = directoryStorage(data, 'kathleen', scan, async () => ({path:'relative', entries:[], truncated:false}));
    await expect(invalidHome.refreshHome()).rejects.toThrow();
    expect((await invalidHome.saved())[0]).toEqual(home);
    await expect(directoryStorage(data, 'local', scan, scanHome).refreshHome()).rejects.toThrow('请选择超算');
    expect(homeReads).toBe(1);
  } finally { await rm(data, {recursive:true, force:true}); }
});

test('tree reads are bounded to reachable folders and browse offline without registering children', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'chasey-directory-tree-'));
  const root = join(temp, 'runs'), go = join(root, 'GO'), neb = join(root, 'NEB');
  try {
    await mkdir(join(go, 'nested'), { recursive: true });
    await mkdir(neb);
    await writeFile(join(neb, 'POSCAR'), 'cell');
    await symlink(go, join(root, 'link'));
    const store = directoryStorage(temp, 'local', readLocalDirectory);
    await expect(store.readTree(root, root)).rejects.toThrow('根目录');
    await store.refresh(root);
    await expect(store.readTree(root, join(root, 'link'))).rejects.toThrow('普通文件夹');
    await expect(store.readTree(root, join(go, 'nested'))).rejects.toThrow('上一级');
    await expect(store.readTree(root, root + '/../runs/GO')).rejects.toThrow('上级路径');
    await expect(store.readTree(root, temp)).rejects.toThrow('根目录');
    await Promise.all([store.readTree(root, go), store.readTree(root, neb)]);
    await store.readTree(root, join(go, 'nested'));
    const offline = directoryStorage(temp, 'local', async () => { throw Error('offline'); });
    expect((await offline.treeSnapshots(root)).map(item => item.path)).toEqual([root, go, neb, join(go, 'nested')]);
    await expect(offline.readTree(root, neb)).rejects.toThrow('offline');
    expect((await offline.treeSnapshots(root)).find(item => item.path === neb)?.entries[0].name).toBe('POSCAR');
    expect((await store.saved()).map(item => item.path)).toEqual([root]);
    await store.refresh(go); // Child explicitly selected on an older version of Chasey.
    await writeFile(join(go, 'INCAR'), 'test');
    await store.readTree(root, go);
    expect((await store.treeSnapshots(root)).find(item => item.path === go)?.entries.map(e => e.name)).toContain('INCAR');
    await rename(go, join(temp, 'moved'));
    await symlink(join(temp, 'moved'), go);
    await store.readTree(root, root);
    expect((await store.treeSnapshots(root)).map(item => item.path)).toEqual([root, neb]);
    expect((await store.saved()).map(item => item.path)).toEqual([go, root]);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('a directory replaced by a symlink cannot be expanded from a stale listing on either reader', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'chasey-directory-symlink-'));
  try {
    const root = join(temp, "quoted ' root"), child = join(root, 'stage'), outside = join(temp, 'outside');
    await mkdir(child, { recursive: true });
    await mkdir(outside);
    await writeFile(join(outside, 'unrelated-file'), 'sample');
    const pythonScan = async (path: string, scope?: string) => {
      const { stdout } = await promisify(execFile)('/bin/sh', ['-c', directoryCommand(path, scope)]);
      return JSON.parse(stdout);
    };
    const stores = [directoryStorage(temp, 'local', readLocalDirectory), archerStorage(temp, pythonScan)];
    for (const store of stores) {
      await store.refresh(root);
      expect((await store.readTree(root, child)).entries).toHaveLength(0);
    }
    await rename(child, join(temp, 'previous'));
    await symlink(outside, child);
    for (const store of stores) {
      await expect(store.readTree(root, child)).rejects.toThrow();
      expect((await store.treeSnapshots(root))[1].entries).toHaveLength(0);
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('evicting old branches keeps the registered root and newest folders available offline', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'chasey-directory-cache-limit-'));
  try {
    const entries = Array.from({ length: 130 }, (_, i) => ({
      name: 'calc-' + i, kind: 'directory' as const, bytes: 0, modified: 0,
    }));
    const store = archerStorage(temp, async path => ({ entries: path === '/work' ? entries : [], truncated: false }));
    await store.refresh('/work');
    for (const entry of entries) await store.readTree('/work', '/work/' + entry.name);
    const snapshots = await store.treeSnapshots('/work');
    expect(snapshots).toHaveLength(129);
    expect(snapshots[0].path).toBe('/work');
    expect(snapshots[0].entries).toHaveLength(130);
    expect(snapshots.slice(1).map(item => item.path)).toEqual(entries.slice(2).map(item => '/work/' + item.name));
    expect(await store.saved()).toHaveLength(1);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('clears only the selected host’s local listings, including the legacy ARCHER2 file', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'chasey-list-clear-'));
  try {
    const calc = join(temp, 'runs'), child = join(calc, 'GO');
    await mkdir(child, { recursive: true });
    await writeFile(join(child, 'OSZICAR'), 'original');
    await writeFile(join(temp, 'ssh-clusters.json'), 'unchanged');
    const store = archerStorage(temp, readLocalDirectory);
    const other = directoryStorage(temp, 'local', readLocalDirectory);
    for (const target of [store, other]) {
      await target.refresh(calc);
      await target.readTree(calc, child);
    }
    expect(await store.cacheSummary()).toEqual({roots: 1, branches: 1});
    await store.clearCache();
    await store.clearCache();
    expect(await store.cacheSummary()).toEqual({roots: 0, branches: 0});
    expect(await savedDirectoryHosts(temp)).toEqual(['local']);
    expect(await other.cacheSummary()).toEqual({roots: 1, branches: 1});
    expect(await readFile(join(temp, 'ssh-clusters.json'), 'utf8')).toBe('unchanged');
    expect(await readFile(join(child, 'OSZICAR'), 'utf8')).toBe('original');
    // A retry also cleans an orphaned branch file left from an interrupted/older cleanup.
    await writeFile(join(temp, 'tree-cache-archer2.json'), JSON.stringify([{}]));
    await store.clearCache();
    await expect(readFile(join(temp, 'tree-cache-archer2.json'))).rejects.toMatchObject({code:'ENOENT'});
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('a clear invalidates already running home, root and branch reads while allowing explicit new reads', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'chasey-list-clear-race-'));
  let release!: () => void;
  const pause = new Promise<void>(resolve => { release = resolve; });
  try {
    let slow = false, started = 0, notifyStarted!: () => void;
    const allStarted = new Promise<void>(resolve => { notifyStarted = resolve; });
    const scan = async (path: string) => {
      if (slow) {
        if (++started === 3) notifyStarted();
        await pause;
      }
      return { entries: path === '/runs' ? [{ name:'GO', kind:'directory' as const, bytes:0, modified:0 }] : [], truncated:false };
    };
    const reader = directoryStorage(temp, 'remote', scan, async () => ({ ...await scan('/home/test'), path:'/home/test' }));
    await reader.refresh('/runs');
    slow = true;
    const oldReads = Promise.allSettled([reader.refresh('/new'), reader.refreshHome(), reader.readTree('/runs', '/runs/GO')]);
    await allStarted;
    const clearing = directoryStorage(temp, 'remote', scan);
    await clearing.clearCache();
    expect(await clearing.cacheSummary()).toEqual({roots:0, branches:0});
    slow = false;
    await reader.refresh('/new');
    release();
    expect((await oldReads).map(result => result.status)).toEqual(['rejected','rejected','rejected']);
    expect((await clearing.saved()).map(item => item.path)).toEqual(['/new']);
    expect(await clearing.cacheSummary()).toEqual({roots:1, branches:0});
  } finally { release(); await rm(temp, { recursive:true, force:true }); }
});
