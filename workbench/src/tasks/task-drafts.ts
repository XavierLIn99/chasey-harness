import { useEffect, useRef, useState } from 'react';
import type { Task } from './types';

type DraftField = 'title' | 'description' | 'notes';
export type TaskDraft = Partial<Record<DraftField, string>>;
const prefix = 'chasey.task-draft.v1:';
const fields: DraftField[] = ['title', 'description', 'notes'];
const keyFor = (task: Task) => prefix + JSON.stringify([task.id, task.createdAt]);

function decode(value: string | null): TaskDraft | undefined {
  if (!value) return;
  try {
    const data = JSON.parse(value);
    const patch: TaskDraft = {};
    for (const field of fields) if (typeof data?.[field] === 'string') patch[field] = data[field];
    if (Object.keys(patch).length) return patch;
  } catch { /* Other valid drafts can still be recovered. */ }
}

function loadDrafts() {
  const found = new Map<string, TaskDraft>();
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index);
      if (!key?.startsWith(prefix)) continue;
      const draft = decode(localStorage.getItem(key));
      if (draft) found.set(key, draft);
    }
  } catch { /* Window memory remains available when local storage is disabled. */ }
  return found;
}

export function useTaskDrafts(tasks: Task[] | undefined) {
  const [drafts, setDrafts] = useState(loadDrafts);
  const live = useRef(drafts);
  const failed = useRef(new Set<string>());
  const [storageFailed, setStorageFailed] = useState(false);
  function replace(key: string, draft?: TaskDraft) {
    const next = new Map(live.current);
    if (draft) next.set(key, draft);
    else next.delete(key);
    live.current = next;
    setDrafts(next);
  }
  function write(key: string, patch: TaskDraft) {
    const draft = Object.keys(patch).length ? patch : undefined;
    replace(key, draft);
    try {
      if (draft) localStorage.setItem(key, JSON.stringify(draft));
      else localStorage.removeItem(key);
      failed.current.delete(key);
    } catch {
      if (draft) failed.current.add(key);
      else failed.current.delete(key);
    }
    setStorageFailed(failed.current.size > 0);
  }
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (!event.key?.startsWith(prefix) || failed.current.has(event.key)) return;
      replace(event.key, decode(event.newValue));
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);
  useEffect(() => {
    if (!storageFailed) return;
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', protect);
    return () => window.removeEventListener('beforeunload', protect);
  }, [storageFailed]);

  function change(task: Task, field: DraftField, value: string) {
    const key = keyFor(task);
    const patch = { ...live.current.get(key) };
    if (value === task[field]) delete patch[field];
    else patch[field] = value;
    write(key, patch);
  }
  function saved(task: Task, submitted: TaskDraft) {
    const key = keyFor(task);
    const patch = { ...live.current.get(key) };
    for (const field of fields) if (patch[field] === submitted[field]) delete patch[field];
    write(key, patch);
  }
  const previousKeys = useRef(new Set<string>());
  useEffect(() => {
    if (!tasks) return;
    const next = new Set<string>();
    for (const task of tasks) {
      const key = keyFor(task);
      next.add(key);
      const draft = live.current.get(key);
      if (!draft) continue;
      const applied = fields.filter(field => task[field] === draft[field]);
      if (applied.length) {
        const pending = { ...draft };
        for (const field of applied) delete pending[field];
        write(key, pending);
      }
    }
    for (const key of previousKeys.current) {
      if (!next.has(key) && live.current.has(key)) write(key, {});
    }
    previousKeys.current = next;
  }, [tasks]);
  const count = tasks?.filter(task => drafts.has(keyFor(task))).length ?? 0;
  return { forTask: (task: Task) => drafts.get(keyFor(task)), count, wasStored: (task: Task) => !failed.current.has(keyFor(task)), change, saved };
}
