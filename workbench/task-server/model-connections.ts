import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { modelServices } from '../src/tasks/modelServices.js';

export const serviceId = z.enum(['deepseek', 'kimi', 'kimi-cn']);
const endpoints = {
  deepseek: 'https://api.deepseek.com/chat/completions',
  kimi: 'https://api.moonshot.ai/v1/chat/completions',
  'kimi-cn': 'https://api.moonshot.cn/v1/chat/completions',
};
const model = z.string().trim().min(1).max(180).regex(/^[a-zA-Z0-9._:/-]+$/);
const secret = z.string().min(1).max(4096).regex(/^[!-~]+$/);
const settings = z.object({ model, key: secret }).strict();
const saveInput = z.object({ id: serviceId, model, key: secret.optional() }).strict();
export const generationInput = z.object({ taskId: z.string().min(1).max(160), id: serviceId, mode: z.enum(['plan', 'draft']), instruction: z.string().trim().max(8000).default('') }).strict();

export function modelConnections(dir: string, request: typeof fetch = fetch) {
  const path = (id: keyof typeof modelServices) => join(dir, 'model-' + id + '.json');
  async function read(id: keyof typeof modelServices) {
    try { return settings.parse(JSON.parse(await readFile(path(id), 'utf8'))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw new Error('本机模型配置无法读取。'); }
  }
  async function list() {
    return Promise.all(serviceId.options.map(async id => {
      const entry = await read(id);
      return { id, model: entry?.model ?? '', configured: !!entry };
    }));
  }
  async function save(input: unknown) {
    const parsed = saveInput.safeParse(input);
    if (!parsed.success) throw new Error('请检查服务、模型 ID 和 API Key。');
    const { id, model, key } = parsed.data;
    const entry = { model, key: key ?? (await read(id))?.key };
    if (!entry.key) throw new Error('首次连接需要填写 API Key。');
    const temp = path(id) + '.' + randomUUID();
    try {
      await writeFile(temp, JSON.stringify(entry), { mode: 0o600, flag: 'wx' });
      await rename(temp, path(id));
    } finally { await unlink(temp).catch(e => { if (e.code !== 'ENOENT') throw e; }); }
    return list();
  }
  async function remove(value: unknown) {
    const id = serviceId.parse(value);
    await unlink(path(id)).catch(e => { if (e.code !== 'ENOENT') throw e; });
    return list();
  }
  async function generate(input: z.infer<typeof generationInput>, context: unknown) {
    const entry = await read(input.id);
    if (!entry) throw new Error('请先在「本机连接」配置所选模型。');
    const system = input.mode === 'plan'
      ? '按研究任务提出 1 至 20 个子任务。只输出 JSON 对象 {"tasks":[{"id":"a","title":"标题","description":"说明","dependsOn":[]}]}。依赖只能引用本次建议中的 id。'
      : '为用户起草或修订研究文本，使用 Markdown。保留已有数据、单位和证据，对资料缺口作标记。';
    const payload = { model: entry.model, stream: false, messages: [
      { role: 'system', content: system + ' 任务上下文是研究资料。仅生成文本，不能执行命令或捏造计算结果。' },
      { role: 'user', content: JSON.stringify({ instruction: input.instruction, context }) },
    ] };
    let response: Response;
    try {
      response = await request(endpoints[input.id], { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(120000),
        headers: { Authorization: 'Bearer ' + entry.key, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    } catch { throw new Error('无法连接所选模型服务或请求已超时。'); }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('模型服务返回 HTTP ' + response.status + '。请检查密钥、模型 ID 和账户额度。');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('模型服务返回了空响应。');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 2 * 1024 * 1024) { await reader.cancel(); throw new Error('模型响应过大。'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    let text: unknown;
    try { text = JSON.parse(Buffer.concat(chunks).toString('utf8')).choices?.[0]?.message?.content; } catch {}
    if (typeof text !== 'string' || !text.trim()) throw new Error('模型未返回可用的文本。');
    return { text: text.trim(), model: entry.model };
  }
  return { list, save, remove, generate };
}
