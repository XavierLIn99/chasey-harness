import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { DreamState } from '../src/tasks/workflow-dreams.js';
import type { WorkflowDraft, WorkflowEntry, WorkflowEvidence, WorkflowPreview, WorkflowSession } from '../src/tasks/workflow-library.js';
import { mineWorkflowDreams } from './workflow-dream-miner.js';

const day = 24 * 60 * 60 * 1000;
const hour = day / 24;
const timestamp = z.string().datetime();
const count = z.number().int().nonnegative();
const savedSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  nextRunAt: timestamp.nullable(),
  fingerprint: z.string().nullable(),
  pending: z.object({fingerprint: z.string(), entryIds: z.array(z.string().uuid())}).nullable(),
  lastRun: z.object({ finishedAt: timestamp, scanned: count, partial: count, created: count,
    entryIds: z.array(z.string().uuid()), unchanged: z.boolean() }).nullable(),
  recentEntryIds: z.array(z.string().uuid()),
  error: z.string().nullable(),
});
type Saved = z.infer<typeof savedSchema>;
interface Dependencies {
  list: () => Promise<WorkflowSession[]>;
  preview: (id: string, offset: number, limit: number) => Promise<WorkflowPreview>;
  entries: () => Promise<WorkflowEntry[]>;
  insert: (id: string, draft: WorkflowDraft) => Promise<WorkflowEntry>;
  mine?: typeof mineWorkflowDreams;
}

function candidateId(key: string) {
  const bytes = createHash('sha256').update('chasey/workflow-dreams/' + key).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x80;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join('-');
}

const normalized = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]/gu, '');
function sameEvidence(a: WorkflowEvidence, b: WorkflowEvidence) {
  if (a.source !== b.source || a.locator !== b.locator) return false;
  const left = normalized(a.excerpt), right = normalized(b.excerpt);
  return left === right || (Math.min(left.length, right.length) >= 12 && (left.includes(right) || right.includes(left)));
}
function alreadyKnown(draft: WorkflowDraft, entries: WorkflowEntry[]) {
  const title = normalized(draft.title);
  return entries.some(entry => entry.versions.some(version => {
    if (title === normalized(version.title)) return true;
    const repeats = draft.evidence.filter(a => version.evidence.some(b => sameEvidence(a, b)));
    return new Set(repeats.map(e => e.locator.split('#')[0])).size >= 2
      && repeats.length * 2 >= draft.evidence.length;
  }));
}

export function createWorkflowDreams(dataDir: string, deps: Dependencies) {
  const file = join(dataDir, 'workflow-dreams.json');
  let saved: Saved;
  let loaded: Promise<void> | undefined;
  let changes = Promise.resolve();
  let active: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let started = false, stopped = false;
  let writeError: string | null = null;

  async function read() {
    try { saved = savedSchema.parse(JSON.parse(await readFile(file, 'utf8'))); }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw Error('经验回顾设置读取失败，请检查本机存档。');
      saved = {version: 1, enabled: false, nextRunAt: null, fingerprint: null, pending: null,
        lastRun: null, recentEntryIds: [], error: null};
    }
  }
  const ready = () => loaded ??= read().catch(error => { loaded = undefined; throw error; });
  function serial<T>(fn: () => Promise<T>) {
    const next = changes.then(fn);
    changes = next.then(() => {}, () => {});
    return next;
  }
  async function store(patch: Partial<Saved>) {
    const next = {...saved, ...patch};
    const temp = file + '.' + randomUUID() + '.tmp';
    await mkdir(dataDir, {recursive: true, mode: 0o700});
    try {
      await writeFile(temp, JSON.stringify(next), {mode: 0o600, flag: 'wx'});
      await rename(temp, file);
    } finally {
      await unlink(temp).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    }
    saved = next;
    writeError = null;
  }
  function view(): DreamState {
    return {enabled: saved.enabled, nextRunAt: saved.nextRunAt, lastRun: saved.lastRun,
      running: !!active, recentEntryIds: saved.recentEntryIds, error: writeError ?? saved.error};
  }
  const after = (interval: number) => new Date(Date.now() + interval).toISOString();
  function schedule() {
    clearTimeout(timer);
    if (!started || stopped || active || !saved.enabled || !saved.nextRunAt) return;
    const delay = writeError ? hour : Math.max(0, Date.parse(saved.nextRunAt) - Date.now());
    timer = setTimeout(() => {
      void run(true).catch(() => { writeError = '自动回顾未能启动，请检查本机设置。'; schedule(); });
    }, Math.min(delay, day));
    timer.unref();
  }

  async function sweep() {
    const sessions = await deps.list();
    if (stopped) return;
    // Backup IDs are content-addressed; order and re-import time do not change the scan.
    const fingerprint = createHash('sha256').update('mining-v1\n' + sessions.map(s => s.id).sort().join('\n')).digest('hex');
    const unchanged = fingerprint === saved.fingerprint && !saved.pending;
    let scanned = 0, partial = 0, readErrors = 0;
    const entryIds: string[] = [];
    if (!unchanged) {
      const result = await (deps.mine ?? mineWorkflowDreams)(sessions, deps.preview, {shouldStop: () => stopped});
      if (stopped) return;
      scanned = result.scanned;
      partial = result.partial;
      readErrors = result.readErrors ?? 0;
      const entries = await deps.entries();
      const oldIds = new Set(entries.map(entry => entry.id));
      const candidates = result.candidates.map(({key, draft}) => ({id:candidateId(key), draft}));
      // Remember which IDs were new before publication. A retry can identify a partially
      // committed batch even if the clock moved or two runs finished in the same millisecond.
      const pending = saved.pending?.fingerprint === fingerprint ? saved.pending : {
        fingerprint, entryIds: candidates.map(c => c.id).filter(id => !oldIds.has(id)),
      };
      await serial(() => store({pending, error: null}));
      for (const {id, draft} of candidates) {
        if (stopped) return;
        const existing = entries.find(e => e.id === id);
        if (existing) {
          if (pending.entryIds.includes(id) && !entryIds.includes(id)) entryIds.push(id);
        } else if (!alreadyKnown(draft, entries)) {
          const entry = await deps.insert(id, draft);
          entries.push(entry);
          entryIds.push(id);
        }
      }
    }
    if (stopped) return;
    const report = {finishedAt: new Date().toISOString(), scanned, partial, created: entryIds.length, entryIds, unchanged};
    await serial(() => store({lastRun: report, fingerprint: readErrors ? null : fingerprint, pending: null,
      recentEntryIds: entryIds.length ? entryIds : saved.recentEntryIds,
      error: readErrors ? '部分备份暂时无法读取，下次回顾会重新尝试。' : null,
      nextRunAt: saved.enabled ? after(readErrors ? hour : day) : null}));
  }

  async function run(automatic = false) {
    await ready();
    return serial(async () => {
      if (stopped) throw Error('经验回顾正在关闭。');
      if (active || (automatic && (!saved.enabled || Date.parse(saved.nextRunAt!) > Date.now()))) {
        if (!active) schedule();
        return view();
      }
      clearTimeout(timer);
      active = sweep().catch(async () => {
        if (stopped) return;
        try { await serial(() => store({error: '经验回顾未完成，请检查备份或本机存储后重试。',
          nextRunAt: saved.enabled ? after(hour) : null})); }
        catch { writeError = '无法保存经验回顾记录，请检查本机存储后重试。'; }
      }).finally(() => { active = undefined; schedule(); });
      return view();
    });
  }
  async function configure(enabled: boolean) {
    await ready();
    return serial(async () => {
      if (stopped) throw Error('经验回顾正在关闭。');
      if (enabled !== saved.enabled) {
        const last = saved.lastRun && Date.parse(saved.lastRun.finishedAt);
        const nextRunAt = enabled ? new Date(Math.max(Date.now(), (last ?? Date.now()) + day)).toISOString() : null;
        await store({enabled, nextRunAt});
      }
      schedule();
      return view();
    });
  }
  return {
    async get() { await ready(); return view(); },
    run: () => run(),
    configure,
    async start() { await ready(); started = true; schedule(); },
    async stop() { stopped = true; clearTimeout(timer); await changes; await active; },
  };
}
