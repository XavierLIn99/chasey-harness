import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { refKey, type FileAction, type FolderRef, type FolderIndex, type IndexedFolder, type SharedFolder, type PlanReceipt } from '../src/tasks/file-plan.js';
import type { FileTransport } from './file-transport.js';

const ref = z.object({ host: z.string().min(1), path: z.string().min(1) });
const filename = z.string().min(1).max(1024).refine(s => !/[\/\u0000-\u001f]/u.test(s) && !['.', '..'].includes(s) && !s.startsWith('.chasey-'), '请选择普通文件名。');
const actionSchema = z.object({ kind: z.enum(['copy', 'move', 'delete']), from: ref, name: filename, to: ref.optional(), targetName: filename.optional() });
type Stamp = { sha256: string; bytes: number; mode: number; identity: string[]; parent: string[] };
type Row = { action: FileAction; source: Stamp; parent?: string[]; recovery?: string };
async function readJson<T>(path: string, fallback: T): Promise<T> {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback; throw e; }
}
async function save(path: string, value: unknown) {
  const temp = path + '.' + randomUUID();
  await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  await rename(temp, path);
}

export function fileOrganizer(dataDir: string, locations: () => Promise<IndexedFolder[]>, io: FileTransport, refresh?: (ref: FolderRef) => Promise<unknown>) {
  const groupFile = join(dataDir, 'folder-shares.json'), lastFile = join(dataDir, 'folder-last-execution.json');
  const archive = join(dataDir, 'file-plan-history');
  const groups = () => readJson<SharedFolder[]>(groupFile, []);
  let editingGroups = false, executing = false;
  let pending: { token: string; rows: Row[]; expires: number } | undefined;
  async function index(): Promise<FolderIndex> { return { locations: await locations(), groups: await groups() }; }
  function known(list: IndexedFolder[], item: FolderRef) {
    const found = list.find(f => refKey(f) === refKey(item));
    if (!found) throw new Error('请先读取此目录并保存到索引。');
    return found;
  }
  async function verify(input: unknown) {
    const { first, second } = z.object({ first: ref, second: ref }).parse(input);
    if (refKey(first) === refKey(second)) throw new Error('请选择两个不同的目录入口。');
    if (editingGroups || executing) throw new Error('另一项操作正在进行。');
    editingGroups = true;
    try {
      const saved = await index();
      known(saved.locations, first); known(saved.locations, second);
      const selected = new Set([refKey(first), refKey(second)]);
      const related = saved.groups.filter(g => g.members.some(m => selected.has(refKey(m))));
      const members = [...new Map([first, second, ...related.flatMap(g => g.members)].map(m => [refKey(m), m])).values()];
      const probe = { name: '.chasey-probe-' + randomUUID(), secret: randomBytes(32).toString('hex') };
      await io.command(first, 'probe-create', probe);
      let match = true;
      try {
        for (const member of members.slice(1)) {
          if (!(await io.command(member, 'probe-read', probe)).match) { match = false; break; }
        }
      } finally { await io.command(first, 'probe-remove', probe); }
      if (!match) throw new Error('另一入口没有读到相同标记。请核对挂载路径；如原有分组已失效，可解除合并。');
      const next = [...saved.groups.filter(g => !related.includes(g)), { members, checkedAt: new Date().toISOString() }];
      await save(groupFile, next);
      pending = undefined;
      return { ...saved, groups: next };
    } finally { editingGroups = false; }
  }
  async function ungroup(input: unknown) {
    const member = ref.parse(input);
    if (editingGroups || executing) throw new Error('另一项操作正在进行。');
    editingGroups = true;
    try {
      const saved = await index();
      const next = saved.groups.filter(g => !g.members.some(m => refKey(m) === refKey(member)));
      await save(groupFile, next); pending = undefined;
      return { ...saved, groups: next };
    } finally { editingGroups = false; }
  }
  async function preview(input: unknown) {
    if (executing) throw new Error('正在执行上一个方案。');
    const actions = z.array(actionSchema).min(1).max(100).parse(input);
    pending = undefined;
    const saved = await index(), occupied = new Set<string>(), rows: Row[] = [];
    function reserve(folder: FolderRef, name: string) {
      const key = refKey(folder);
      const group = saved.groups.find(g => g.members.some(m => refKey(m) === key));
      const fileKey = JSON.stringify([group ? refKey(group.members[0]) : key, name]);
      if (occupied.has(fileKey)) throw new Error('方案中多次使用了同一个文件位置：' + name);
      occupied.add(fileKey);
    }
    for (const [i, action] of actions.entries()) {
      try {
        const based = known(saved.locations, action.from);
        if (!based.files.includes(action.name)) throw new Error('源文件未收录，请刷新清单。');
        reserve(action.from, action.name);
        const source: Stamp = await io.command(action.from, 'inspect', { name: action.name });
        const row: Row = { action, source };
        if (action.kind !== 'delete') {
          if (!action.to) throw new Error('请选择目标目录。');
          known(saved.locations, action.to);
          const name = action.targetName || action.name;
          reserve(action.to, name);
          row.parent = (await io.command(action.to, 'target', { name })).parent;
        }
        if (action.kind !== 'copy') row.recovery = '.chasey-trash-' + randomUUID();
        rows.push(row);
      } catch (e) { throw new Error('第 ' + (i + 1) + ' 项 · ' + (e as Error).message); }
    }
    const token = randomUUID();
    pending = { token, rows, expires: Date.now() + 30 * 60000 };
    return { token, rows: rows.map(({ action, source, recovery }) => ({ action, bytes: source.bytes, sha256: source.sha256, recovery })) };
  }
  async function last() {
    const saved = await readJson<PlanReceipt | null>(lastFile, null);
    if (saved?.state === 'running' && !executing) saved.state = 'interrupted';
    return saved;
  }
  async function history(): Promise<PlanReceipt[]> {
    let files: string[] = [];
    try { files = await readdir(archive); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    const receipts = await Promise.all(files.filter(f => f.endsWith('.json')).map(f => readJson<PlanReceipt | null>(join(archive, f), null)));
    const recent = await last();
    return [...(recent ? [recent] : []), ...receipts.filter((r): r is PlanReceipt => !!r && r.token !== recent?.token)
      .sort((a, b) => (b.startedAt || '').localeCompare(a.startedAt || ''))].map(r =>
        r.state === 'running' && r.token !== recent?.token ? { ...r, state:'interrupted' } : r);
  }
  async function execute(token: unknown) {
    if (typeof token !== 'string' || !token) throw new Error('请先预览方案。');
    const previous = await last();
    if (previous?.token === token) return previous;
    if (executing || editingGroups) throw new Error('另一项操作正在进行。');
    if (!pending || token !== pending.token || pending.expires < Date.now()) throw new Error('预览已失效，请重新预览。');
    const { rows } = pending; pending = undefined; executing = true;
    const receipt: PlanReceipt = { token, state: 'running', startedAt: new Date().toISOString(), actions: rows.map(r => r.action), lines: rows.map(() => '未执行') };
    let current = 0;
    try {
      await mkdir(archive, { recursive: true, mode: 0o700 });
      // Preserve the previous journal, including interrupted executions, before replacing it.
      if (previous) await save(join(archive, previous.token + '.json'), previous);
      await save(lastFile, receipt);
      // Check all inputs and destinations before writing the first file.
      for (const [i, r] of rows.entries()) {
        current = i;
        const a = r.action;
        const stamp = await io.command(a.from, 'inspect', { name: a.name, identity: r.source.identity, parent: r.source.parent });
        if (stamp.sha256 !== r.source.sha256) throw new Error('源文件已变化，请重新预览。');
        if (a.kind !== 'delete') await io.command(a.to!, 'target', { name: a.targetName || a.name, parent: r.parent });
      }
      for (const [i, r] of rows.entries()) {
        current = i;
        const a = r.action;
        const source = { ...r.source, name: a.name };
        const recoveryPath = r.recovery && join(a.from.path, r.recovery, a.name);
        receipt.lines[i] = '正在执行，请核对来源与目标' + (recoveryPath ? '；回收路径 ' + recoveryPath : '');
        await save(lastFile, receipt);
        if (a.kind !== 'delete') {
          const name = a.targetName || a.name;
          await io.transfer(a.from, source, a.to!, { ...r.source, parent: r.parent, name });
          receipt.lines[i] = '目标已写入';
        }
        if (r.recovery) {
          if (a.kind === 'move') {
            const dest = await io.command(a.to!, 'inspect', { name: a.targetName || a.name, parent: r.parent });
            if (dest.sha256 !== r.source.sha256) throw new Error('目标校验失败，已保留源文件。');
          }
          await io.command(a.from, 'recoverable-remove', { ...source, recovery: r.recovery });
          receipt.lines[i] = (a.kind === 'delete' ? '已移入回收目录 ' : '已移动，原件备份 ') + recoveryPath;
        } else receipt.lines[i] = '已复制并校验';
        await save(lastFile, receipt);
      }
      receipt.state = 'completed';
    } catch (e) {
      receipt.lines[current] += ' · ' + (e as Error).message;
      receipt.state = 'failed';
    } finally {
      try {
        if (refresh) {
          const touched = new Map<string, FolderRef>();
          for (const row of rows) {
            const a = row.action;
            if (a.kind !== 'copy') touched.set(refKey(a.from), a.from);
            if (a.kind !== 'delete' && a.to) touched.set(refKey(a.to), a.to);
          }
          const failed: string[] = [];
          for (const item of touched.values()) {
            try { await refresh(item); } catch { failed.push(item.host + ' · ' + item.path); }
          }
          receipt.indexNote = failed.length ? '请重新读取以下清单：' + failed.join('，') : '已刷新操作涉及的目录清单。';
        }
        await save(lastFile, receipt);
      } finally { executing = false; }
    }
    return receipt;
  }
  return { index, verify, ungroup, preview, execute, last, history };
}
