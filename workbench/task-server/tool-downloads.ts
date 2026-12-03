import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID, createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, copyFile, link, lstat, open, realpath, stat, unlink } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ToolArtifact, ToolDownload, ToolInstallReport } from '../src/tasks/tool-install.js';
import { publishExclusiveOnMac } from './publish-macos.js';
import { isAllowedArtifactUrl } from './tool-release-sources.js';

const execute = promisify(execFile);
async function markMacInstaller(path: string, filename: string) {
  if (process.platform !== 'darwin' || !/\.(dmg|pkg|zip|sh|exe|xz|bz2)$/i.test(filename)) return;
  const value = '0083;' + Math.floor(Date.now() / 1000).toString(16) + ';Chasey;' + randomUUID();
  try { await execute('/usr/bin/xattr', ['-w','com.apple.quarantine',value,path], { timeout:5000 }); }
  catch { throw Error('无法写入 macOS 下载来源标记，请更换文件夹或使用浏览器下载。'); }
}
const maxBytes = 2 * 1024 ** 3;
const limit = 4;
const redirects = new Set([301, 302, 303, 307, 308]);

async function requestArtifact(report: ToolInstallReport, artifact: ToolArtifact, signal: AbortSignal, http: typeof fetch) {
  const origin = new URL(artifact.url);
  let url = origin;
  for (let hops = 0; hops <= 5; hops++) {
    if (!isAllowedArtifactUrl(report.tool, url, origin)) throw Error('下载地址未通过发行来源核对，请使用官方下载页面。');
    const response = await http(url, { redirect: 'manual', signal, credentials: 'omit', headers: { 'Accept-Encoding': 'identity' } });
    if (response.status === 200 && response.body) return response;
    await response.body?.cancel();
    const location = response.headers.get('location');
    if (!redirects.has(response.status) || !location) throw Error('发行方未返回安装包，请重新检查版本或打开官方下载页。');
    url = new URL(location, url);
  }
  throw Error('下载重定向过多，请使用官方下载页。');
}

async function requireNewFile(path: string) {
  try { await lstat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  throw Error('目标文件夹已有同名文件，请选择其他文件夹。');
}

type Entry = { info: ToolDownload; controller: AbortController; done: Promise<void> };
export function toolDownloads(http: typeof fetch = fetch) {
  const entries = new Map<string, Entry>();

  async function start(report: ToolInstallReport, directory: string): Promise<ToolDownload> {
    const artifact = report.release.artifact;
    if (!artifact) throw Error('该版本请通过官方下载页面获取。');
    if (!artifact.fileName || artifact.fileName.length > 240 || basename(artifact.fileName) !== artifact.fileName ||
      /[\\/:\u0000-\u001f\u007f]/.test(artifact.fileName) || artifact.fileName.startsWith('.')) throw Error('官方文件名无效。');
    if (!isAbsolute(directory) || /[\u0000-\u001f\u007f]/.test(directory)) throw Error('请选择已有的本机文件夹。');
    const folder = await realpath(directory);
    const parent = await stat(folder, {bigint:true});
    if (!parent.isDirectory()) throw Error('请选择文件夹。');
    await access(folder, constants.W_OK);
    const target = join(folder, artifact.fileName);
    await requireNewFile(target);
    const running = [...entries.values()].filter(item => item.info.status === 'running');
    if (running.some(item => item.info.path === target)) throw Error('这个文件已在下载，请查看进度。');
    if (running.length >= limit) throw Error('已有四项下载正在进行，请稍后重试。');
    if (entries.size >= 64) {
      for (const [id, item] of entries) if (item.info.status !== 'running') { entries.delete(id); break; }
    }
    const controller = new AbortController();
    const info: ToolDownload = { id: randomUUID(), status: 'running', path: target, received: 0, total: artifact.bytes };
    const temp = join(folder, '.chasey-' + info.id + '.part');
    const entry: Entry = { info, controller, done: Promise.resolve() };
    entries.set(info.id, entry);
    entry.done = (async () => {
      let temporary: Awaited<ReturnType<typeof open>> | undefined;
      try {
        const response = await requestArtifact(report, artifact, AbortSignal.any([controller.signal, AbortSignal.timeout(20 * 60_000)]), http);
        const size = response.headers.get('content-length');
        const expected = size && /^\d+$/.test(size) ? Number(size) : undefined;
        if (response.headers.get('content-type')?.toLowerCase().includes('text/html') || expected === 0 ||
            (expected !== undefined && (expected > maxBytes || (artifact.bytes !== undefined && expected !== artifact.bytes)))) {
          await response.body?.cancel(); throw Error('返回的文件类型或大小与安装包不符，请重新检查版本。');
        }
        info.total = artifact.bytes ?? expected;
        temporary = await open(temp, 'wx', 0o600);
        const digest = createHash('sha256');
        const progress = new Transform({ transform(chunk: Buffer, _encoding, callback) {
          info.received += chunk.length;
          if (info.received > maxBytes || (info.total !== undefined && info.received > info.total)) {
            callback(Error('下载超出预期大小。')); return;
          }
          digest.update(chunk); callback(null, chunk);
        }});
        await pipeline(Readable.from(response.body as unknown as AsyncIterable<Uint8Array>), progress, temporary.createWriteStream(), {signal:controller.signal});
        if (!info.received || (info.total !== undefined && info.received !== info.total) ||
            (artifact.sha256 && digest.digest('hex') !== artifact.sha256.toLowerCase())) throw Error('文件校验失败，请重新检查版本后下载。');
        const current = await stat(folder, {bigint:true});
        if (current.dev !== parent.dev || current.ino !== parent.ino) throw Error('目标文件夹已变化，请重新选择。');
        await markMacInstaller(temp, artifact.fileName);
        try { await link(temp, target); }
        catch (error) {
          const code = (error as NodeJS.ErrnoException).code ?? '';
          if (code === 'EEXIST') throw Error('目标出现同名文件，请改选文件夹。');
          if (!['ENOTSUP','EOPNOTSUPP','EPERM','EXDEV'].includes(code)) throw error;
          if (process.platform === 'darwin') await publishExclusiveOnMac(temp, target);
          else await copyFile(temp, target, constants.COPYFILE_EXCL);
        }
        info.status = 'succeeded';
      } catch (error) {
        info.status = 'failed';
        info.error = error instanceof Error && /[\u3400-\u9fff]/.test(error.message) ? error.message : '下载未完成，请检查网络和目标文件夹后重试。';
      } finally {
        if (temporary) { await temporary.close().catch(() => {}); await unlink(temp).catch(() => {}); }
      }
    })();
    return {...info};
  }
  return {
    start,
    get(id: string) { const entry = entries.get(id); return entry ? {...entry.info} : undefined; },
    activeCount() { return [...entries.values()].filter(e => e.info.status === 'running').length; },
    async stop() { for (const e of entries.values()) e.controller.abort(); await Promise.all([...entries.values()].map(e => e.done)); },
  };
}
