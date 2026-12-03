import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { posix } from 'node:path';
import type { DirectoryListing } from '../src/tasks/storage.js';

const pendingEdits = new Map<string, Promise<unknown>>();
const treeCacheLimit = 128;

// Root and branch snapshots form a single cache. Multiple store instances can open it.
export function withListingFiles<T>(rootFile: string, work: () => Promise<T>): Promise<T> {
  const result = (pendingEdits.get(rootFile) ?? Promise.resolve()).then(work, work);
  pendingEdits.set(rootFile, result);
  return result.finally(() => {
    if (pendingEdits.get(rootFile) === result) pendingEdits.delete(rootFile);
  });
}

export function directoryPath(input: unknown, tree = false) {
  if (typeof input !== 'string' || !input.startsWith('/') || input.length > 4096 || /[\u0000-\u001f]/u.test(input)) {
    throw new Error('请输入以 / 开头的文件夹完整路径。');
  }
  if (tree && input.split('/').includes('..')) throw new Error('目录树内不能使用上级路径。');
  return posix.resolve(input);
}

export async function readListings(filename: string): Promise<DirectoryListing[]> {
  try { return JSON.parse(await readFile(filename, 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

// Call within withListingFiles so all read/modify/write steps are serialized.
export async function saveListing(filename: string, listing: DirectoryListing, kind: 'recent' | 'in-place' | 'tree') {
  const current = await readListings(filename);
  let updated: DirectoryListing[];
  if (kind === 'in-place') {
    if (!current.some(item => item.path === listing.path)) throw new Error('请先选择并读取根目录。');
    updated = current.map(item => item.path === listing.path ? listing : item);
  } else {
    updated = [listing, ...current.filter(item => item.path !== listing.path)];
    if (kind === 'tree') updated = updated.slice(0, treeCacheLimit);
  }
  const temporary = filename + '.' + randomUUID();
  try {
    await writeFile(temporary, JSON.stringify(updated), { mode: 0o600, flag: 'wx' });
    await rename(temporary, filename);
  } finally { await unlink(temporary).catch(() => {}); }
  return updated;
}

export function treeIndex(root: string, registered: DirectoryListing[], cached: DirectoryListing[]) {
  if (!registered.some(item => item.path === root)) throw new Error('请先选择并读取根目录。');
  const prefix = root === '/' ? '/' : root + '/';
  const indexed = new Map<string, DirectoryListing>();
  for (const item of [...registered, ...cached]) {
    if (item.path !== root && !item.path.startsWith(prefix)) continue;
    const prior = indexed.get(item.path);
    if (!prior || item.savedAt > prior.savedAt) indexed.set(item.path, item);
  }
  return indexed;
}

export function reachableListings(root: string, indexed: Map<string, DirectoryListing>) {
  const listings = [indexed.get(root)!];
  const seen = new Set([root]);
  for (let i = 0; i < listings.length; i++) {
    const parent = listings[i];
    for (const entry of parent.entries) {
      if (entry.kind !== 'directory') continue;
      const child = indexed.get(posix.join(parent.path, entry.name));
      if (child && !seen.has(child.path)) {
        seen.add(child.path);
        listings.push(child);
      }
    }
  }
  return listings;
}

export function requireTreeBranch(root: string, path: string, indexed: Map<string, DirectoryListing>) {
  if (path === root) return;
  if (!path.startsWith(root === '/' ? '/' : root + '/')) throw new Error('请选择所选根目录内的文件夹。');
  let parent = root;
  for (const part of posix.relative(root, path).split('/')) {
    if (!indexed.get(parent)?.entries.some(entry => entry.kind === 'directory' && entry.name === part)) {
      throw new Error('请先读取上一级目录，并选择其中的普通文件夹。');
    }
    parent = posix.join(parent, part);
  }
}
