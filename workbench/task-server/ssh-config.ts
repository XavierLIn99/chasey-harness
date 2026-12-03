import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const maxBytes = 1024 * 1024;
export function isHostAlias(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,252}$/i.test(value);
}

// Enumerate literal Host declarations only. Other directives stay with the SSH client.
export function parseSshConfig(text: string) {
  const names = new Map<string, string>();
  let includes = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*Include(?:\s|=)/i.test(line)) includes = true;
    const declaration = /^\s*Host(?:\s*=\s*|\s+)(.*)$/i.exec(line);
    if (!declaration) continue;
    for (const token of declaration[1].match(/"[^"]*"|[^\s]+/g) ?? []) {
      if (token.startsWith('#')) break;
      const alias = token.replace(/^"(.*)"$/, '$1');
      if (isHostAlias(alias) && !names.has(alias.toLowerCase())) names.set(alias.toLowerCase(), alias);
    }
  }
  return { aliases: [...names.values()], includes };
}
export async function readSshConfig() {
  const path = join(homedir(), '.ssh', 'config');
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || info.size > maxBytes) throw new Error('请选择不超过 1 MiB 的普通 SSH 配置文件。');
    const data = Buffer.alloc(info.size + 1);
    const {bytesRead} = await file.read(data, 0, data.length, 0);
    if (bytesRead !== info.size) throw new Error('SSH 配置刚刚发生变化，请再读一次。');
    return parseSshConfig(data.toString('utf8', 0, bytesRead));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') throw new Error('本机没有找到 ~/.ssh/config。');
    if (code === 'EACCES' || code === 'EPERM') throw new Error('当前账户没有读取 ~/.ssh/config 的权限。');
    throw error;
  } finally { await file?.close(); }
}
