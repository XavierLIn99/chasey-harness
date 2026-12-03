import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const tenMiB = 10 * 1024 * 1024;
const maxBytes = 32 * 1024 * 1024;
const lifetime = 5 * 60 * 1000;
const exportSchema = z.object({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}\.(cif|xyz)$/, '结构导出文件名无效。'),
  text: z.string().min(1).max(tenMiB),
}).strict();

export function createStructureDownloads() {
  const files = new Map<string, {name:string; text:string; size:number; expires:number}>();
  let used = 0;
  function discard(id:string) {
    const file = files.get(id);
    if (file) { used -= file.size; files.delete(id); }
  }
  function prune() {
    const now = Date.now();
    for (const [id,file] of files) if (file.expires <= now) discard(id);
  }
  return {
    stage(input:unknown) {
      const {name,text} = exportSchema.parse(input);
      const size = Buffer.byteLength(text);
      if (size > tenMiB) throw Error('导出文件超过 10 MiB，请减少动画帧数。');
      if (!(name.endsWith('.cif') ? /^data_[A-Za-z0-9_]/.test(text) : /^[1-9][0-9]*\n/.test(text)))
        throw Error('导出内容与文件格式不符。');
      prune();
      for (const id of files.keys()) {
        if (files.size < 32 && used + size <= maxBytes) break;
        discard(id);
      }
      const id = randomUUID();
      files.set(id,{name,text,size,expires:Date.now() + lifetime}); used += size;
      return {url:'/api/v1/structures/exports/' + id};
    },
    get(id:string) {
      prune();
      return files.get(id);
    },
  };
}
