import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { personalCheckSchema } from '../src/tasks/personal-checks.js';

export const assistantChoiceSchema = z.discriminatedUnion('id', [
  z.object({id:z.enum(['none','codex','claude','harness'])}).strict(),
  z.object({id:z.literal('custom'), name:z.string().trim().min(1).max(80).regex(/^[^\u0000-\u001f\u007f]+$/)}).strict(),
]);

const settingsSchema = z.object({
  assistant: assistantChoiceSchema.optional(),
  autoShow: z.boolean(),
  items: z.array(personalCheckSchema).refine(items => items.length === new Set(items.map(item => item.id)).size),
}).strict();
type Settings = z.infer<typeof settingsSchema>;

export function personalSetupStore(dataDir: string) {
  const path = join(dataDir, 'personal-setup.json');
  let pending = Promise.resolve();

  async function read(): Promise<Settings> {
    try { return settingsSchema.parse(JSON.parse(await readFile(path, 'utf8'))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { autoShow: true, items: [] };
      throw Error('无法读取本机的检查清单和启动偏好，请检查 personal-setup.json。');
    }
  }

  function change(update: (state: Settings) => Settings | Promise<Settings>) {
    const result = pending.then(async () => {
      const next = await update(await read());
      const temp = path + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
        await rename(temp, path);
      } finally {
        await rm(temp, { force: true });
      }
      return next;
    });
    pending = result.then(() => {}, () => {});
    return result;
  }

  return {
    async get() { await pending; return read(); },
    setAssistant(selection: z.infer<typeof assistantChoiceSchema>, ifUnset = false) {
      return change(state => ifUnset && state.assistant ? state : { ...state, assistant: selection });
    },
    setAutoShow(autoShow: boolean) { return change(state => ({ ...state, autoShow })); },
    upsert(item: Settings['items'][number]) {
      return change(state => {
        const index = state.items.findIndex(old => old.id === item.id);
        if (index === -1) state.items.push(item);
        else state.items[index] = item;
        return state;
      });
    },
    registerApplication(name: string, path: string) {
      return change(state => {
        if (!state.items.some(item => item.kind === 'app' && item.path === path)) {
          state.items.push(personalCheckSchema.parse({ id: 'app-' + randomUUID(), name, path, kind: 'app' }));
        }
        return state;
      });
    },
    bindPython(ids: string[], path: string, hasModules: (modules: string[]) => Promise<boolean>) {
      return change(async state => {
        const keys = new Set(ids);
        const items = state.items.filter(item => keys.has(item.id));
        if (items.length !== keys.size || items.some(item => item.kind !== 'python' || !item.module))
          throw Error('个人清单已更改，请重新选择需要绑定的 Python 库。');
        if (!await hasModules([...new Set(items.map(item => item.module!))]))
          throw Error('新环境尚未找到全部所选模块，请核对库名和安装结果。');
        for (const item of items) item.path = path;
        return state;
      });
    },
    remove(id: string) {
      return change(state => ({ ...state, items: state.items.filter(item => item.id !== id) }));
    },
  };
}
