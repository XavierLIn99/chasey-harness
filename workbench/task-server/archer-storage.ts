import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readdir, opendir, lstat, realpath, rm } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { z } from 'zod';
import type { DirectoryListing } from '../src/tasks/storage.js';
import { isHostAlias } from './ssh-config.js';
import { directoryPath, readListings, saveListing, treeIndex, reachableListings, requireTreeBranch, withListingFiles } from './directory-tree-cache.js';

const execute = promisify(execFile);
const remoteProgram = `import json, os, stat, sys
rows = []
truncated = False
if len(sys.argv) == 1:
    home = os.path.expanduser('~')
    if not os.path.isabs(home):
        raise ValueError('Cannot determine account home directory')
    directory_path = os.path.realpath(home)
else:
    directory_path = sys.argv[1]
fd = None
if len(sys.argv) > 2:
    root = sys.argv[2]
    parts = os.path.relpath(directory_path, root).split('/')
    if '..' in parts:
        raise ValueError('outside selected root')
    fd = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
    for part in parts:
        if part == '.':
            continue
        child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
        os.close(fd)
        fd = child
with os.scandir(directory_path if fd is None else fd) as directory:
    for entry in directory:
        if len(rows) == 500:
            truncated = True
            break
        try:
            info = entry.stat(follow_symlinks=False)
        except FileNotFoundError:
            continue
        mode = info.st_mode
        kind = 'directory' if stat.S_ISDIR(mode) else 'file' if stat.S_ISREG(mode) else 'link' if stat.S_ISLNK(mode) else 'other'
        rows.append(dict(name=entry.name, kind=kind, bytes=info.st_size, modified=info.st_mtime))
if fd is not None:
    os.close(fd)
rows.sort(key=lambda row: (row['kind'] != 'directory', row['name']))
print(json.dumps(dict(path=directory_path, entries=rows, truncated=truncated)))`;

function quoteRemoteArgument(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

const remoteListing = z.object({
  truncated: z.boolean(),
  entries: z.array(z.object({
    name: z.string().min(1).max(1024).refine(name => !name.includes('/') && name !== '.' && name !== '..'),
    kind: z.enum(['file', 'directory', 'link', 'other']),
    bytes: z.number().nonnegative(),
    modified: z.number().finite(),
  })).max(500),
});

export function directoryCommand(directory?: string, treeRoot?: string) {
  const args = [remoteProgram];
  if (directory !== undefined) args.push(directory);
  if (treeRoot !== undefined) args.push(treeRoot);
  return 'python3 -c ' + args.map(quoteRemoteArgument).join(' ');
}

const remoteSnapshot = remoteListing.extend({ path: z.string().transform(path => directoryPath(path, true)) });

async function readRemoteSnapshot(host: string, command: string, controlPath?: string) {
  if (!isHostAlias(host)) throw new Error('请选择有效的 SSH 主机。');
  try {
    const result = await execute('/usr/bin/ssh', [
      ...(controlPath ? ['-S', controlPath, '-o', 'ControlMaster=no'] : []),
      '-T', '-n', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
      '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no',
      '-o', 'ConnectTimeout=10', host, command,
    ], { timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
    return remoteSnapshot.parse(JSON.parse(result.stdout));
  } catch (error) {
    const detail = (error as {stderr?: string}).stderr?.trim().split('\n').pop();
    if (/permission denied.*(?:publickey|keyboard-interactive|password)|authentication failed/i.test(detail ?? ''))
      throw new Error(host + ' 需要重新登录。请在「超算资源」连接这台主机后重试。');
    throw new Error('读取 ' + host + ' 目录失败。请在「超算资源」连入主机，并确认远程 Python 3 和目录权限。' + (detail ? ' ' + detail.slice(0, 300) : ''));
  }
}

export function readRemoteDirectory(host: string, directory: string, controlPath?: string, treeRoot?: string) {
  return readRemoteSnapshot(host, directoryCommand(directory, treeRoot), controlPath);
}

export function readRemoteHomeDirectory(host: string, controlPath?: string) {
  return readRemoteSnapshot(host, directoryCommand(), controlPath);
}

type Scan = (directory: string, treeRoot?: string) => Promise<Pick<DirectoryListing, 'entries' | 'truncated'>>;
type HomeScan = () => Promise<Omit<DirectoryListing, 'savedAt'>>;
const clearGenerations = new Map<string, number>();

export function directoryStorage(dataDir: string, host: string, scan: Scan, scanHome?: HomeScan) {
  if (!isHostAlias(host)) throw new Error('请选择有效的目录来源。');
  const filename = join(dataDir, host === 'archer2' ? 'archer2-directories.json' : 'directories-' + host + '.json');
  const treeFile = join(dataDir, 'tree-cache-' + host + '.json');
  const saved = () => withListingFiles(filename, () => readListings(filename));
  const listings = () => withListingFiles(filename, () => Promise.all([readListings(filename), readListings(treeFile)]));
  const generation = () => clearGenerations.get(filename) ?? 0;
  function ensureCurrent(started: number) {
    if (started !== generation()) throw new Error('本机目录清单已清除。可重新读取目录。');
  }
  function commit(started: number, listing: DirectoryListing, kind: 'recent' | 'in-place' | 'tree') {
    ensureCurrent(started);
    return withListingFiles(filename, () => saveListing(kind === 'tree' ? treeFile : filename, listing, kind));
  }
  const active = new Map<string, Promise<DirectoryListing>>();
  let lastRead = 0;
  function scanOnce(source: string, load: HomeScan) {
    const key = JSON.stringify([generation(), source]);
    const pending = active.get(key);
    if (pending) return pending;
    const read = async () => {
      const snapshot = remoteSnapshot.parse(await load());
      lastRead = Math.max(Date.now(), lastRead + 1);
      return { ...snapshot, savedAt: new Date(lastRead).toISOString() };
    };
    const promise = read().finally(() => active.delete(key));
    active.set(key, promise);
    return promise;
  }
  function readDirectory(directory: string, root?: string) {
    return scanOnce(JSON.stringify([directory, root]), async () => ({ ...await scan(directory, root), path: directory }));
  }
  async function index(root: string) {
    const [registered, cached] = await listings();
    return treeIndex(root, registered, cached);
  }
  return {
    saved,
    async cacheSummary() {
      const [roots, branches] = await listings();
      return { roots: roots.length, branches: branches.length };
    },
    async clearCache() {
      clearGenerations.set(filename, generation() + 1);
      await withListingFiles(filename, async () => {
        // Keep the discoverable root file until the branches have been cleared, so an interrupted clear is retryable.
        await rm(treeFile, { force: true });
        await rm(filename, { force: true });
      });
    },
    async refresh(input: unknown) {
      const started = generation();
      const listing = await readDirectory(directoryPath(input));
      return commit(started, listing, 'recent');
    },
    async refreshHome() {
      if (host === 'local' || !scanHome) throw new Error('请选择超算以读取远程主目录。');
      const started = generation();
      const listing = await scanOnce('home', scanHome);
      return commit(started, listing, 'recent');
    },
    async readTree(rootInput: unknown, pathInput: unknown) {
      const started = generation();
      const root = directoryPath(rootInput, true), directory = directoryPath(pathInput, true);
      requireTreeBranch(root, directory, await index(root));
      ensureCurrent(started);
      const listing = await readDirectory(directory, directory === root ? undefined : root);
      await commit(started, listing, directory === root ? 'in-place' : 'tree');
      return listing;
    },
    async treeSnapshots(input: unknown) {
      const root = directoryPath(input, true);
      return reachableListings(root, await index(root));
    },
  };
}

export function archerStorage(dataDir: string, scan: Scan = (path, root) => readRemoteDirectory('archer2', path, undefined, root),
  scanHome: HomeScan = () => readRemoteHomeDirectory('archer2')) {
  return directoryStorage(dataDir, 'archer2', scan, scanHome);
}

export async function readLocalDirectory(directory: string, treeRoot?: string): Promise<Pick<DirectoryListing, 'entries' | 'truncated'>> {
  // A folder listed previously may now be a symlink. Explicitly chosen roots may themselves be links.
  if (treeRoot !== undefined) {
    const expected = posix.join(await realpath(treeRoot), posix.relative(treeRoot, directory));
    const check = async () => {
      if (await realpath(directory) !== expected) throw new Error('这个文件夹路径已变为软链接，请重新读取上一级目录。');
    };
    if (posix.relative(treeRoot, directory).split('/').includes('..')) throw new Error('目录位于所选根目录之外。');
    await check();
    const listing = await scanLocal(directory);
    await check();
    return listing;
  }
  return scanLocal(directory);
}

async function scanLocal(directory: string): Promise<Pick<DirectoryListing, 'entries' | 'truncated'>> {
  const entries: DirectoryListing['entries'] = [];
  let truncated = false;
  for await (const entry of await opendir(directory)) {
    if (entries.length === 500) { truncated = true; break; }
    const info = await lstat(join(directory, entry.name)).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info) continue;
    entries.push({ name: entry.name, kind: info.isDirectory() ? 'directory' : info.isFile() ? 'file' : info.isSymbolicLink() ? 'link' : 'other',
      bytes: info.size, modified: info.mtimeMs / 1000 });
  }
  entries.sort((a, b) => Number(b.kind === 'directory') - Number(a.kind === 'directory') || a.name.localeCompare(b.name));
  return { entries, truncated };
}

export async function savedDirectoryHosts(dataDir: string) {
  return (await readdir(dataDir)).flatMap(name => {
    if (name === 'archer2-directories.json') return ['archer2'];
    const match = /^directories-(.+)\.json$/.exec(name);
    return match && isHostAlias(match[1]) ? [match[1]] : [];
  });
}
