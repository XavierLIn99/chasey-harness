import { z } from 'zod';
import type { InstallTool, ToolArtifact, ToolRelease } from '../src/tasks/tool-install.js';

const vestaPage = 'https://www.jp-minerals.org/vesta/en/download.html';
const ovitoPage = 'https://www.ovito.org/';
const miniforgePage = 'https://conda-forge.org/download/';
const missingFile = '请到官方下载页选择适合本机的安装包。';
const maxMetadata = 16 * 1024 * 1024;
const packageName = /^[a-z0-9](?:[a-z0-9_.-]{0,126}[a-z0-9])?$/i;
const normalizeName = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-');

type Options = { fetcher?: typeof fetch; platform?: string; arch?: string; channel?: 'stable' | 'development' };
type SourceReader = (url: string) => Promise<string>;

function httpsOnly(url: URL) {
  return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash;
}

const paths: Partial<Record<InstallTool, { host: string; path: RegExp }>> = {
  vesta: { host: 'www.jp-minerals.org', path: /^\/vesta\/archives\/(?:[0-9]+(?:\.[0-9]+){2}|testing)\/VESTA(?:\.dmg|(?:-win64|-arm64)?\.zip|-gtk[23](?:-x86_64|-arm64)?\.tar\.(?:xz|bz2))$/ },
  ovito: { host: 'www.ovito.org', path: /^\/download\/master\/ovito-basic-[0-9]+(?:\.[0-9]+){2}-(?:macos-(?:arm64|x86_64)\.dmg|win64\.exe|(?:aarch64|x86_64)\.tar\.xz)$/ },
  python: { host: 'www.python.org', path: /^\/ftp\/python\/[0-9]+(?:\.[0-9]+){2}\/python-[0-9]+(?:\.[0-9]+){2}(?:-macos[0-9.]+\.pkg|-(?:arm64|amd64)\.exe|\.exe)$/ },
  conda: { host: 'github.com', path: /^\/conda-forge\/miniforge\/releases\/download\/[0-9]+(?:\.[0-9]+){2}-[0-9]+\/Miniforge3-(?:[0-9]+(?:\.[0-9]+){2}-[0-9]+-)?(?:MacOSX-(?:arm64|x86_64)\.(?:pkg|sh)|Windows-(?:arm64|x86_64)\.exe|Linux-(?:x86_64|aarch64|ppc64le|riscv64)\.sh)$/ },
  pypi: { host: 'files.pythonhosted.org', path: /^\/packages\/[\da-f]{2}\/[\da-f]{2}\/[\da-f]{60}\/[\w.+!-]+\.whl$/i },
};

export function isAllowedArtifactUrl(tool: InstallTool, url: URL, original: URL): boolean {
  const rule = paths[tool];
  if (!rule || !httpsOnly(original) || !httpsOnly(url) || original.hostname !== rule.host ||
      original.search || !rule.path.test(original.pathname)) return false;
  if (url.href === original.href) return true;
  // GitHub issues signed, short-lived CDN redirects for this particular Miniforge repository.
  return tool === 'conda' && url.hostname === 'release-assets.githubusercontent.com' &&
    /^\/github-production-release-asset\/221584272\/[a-z0-9-]+$/i.test(url.pathname);
}

async function officialText(fetcher: typeof fetch, url: string) {
  const res = await fetcher(url, {
    redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { 'User-Agent': 'Chasey-Tool-Assistant', Accept: 'application/json, text/html' },
  });
  if (!res.ok || !res.body) throw Error('未能读取官方发布信息。');
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxMetadata) throw Error('官方发布信息体积过大。');
      parts.push(value);
    }
  } finally { if (bytes > maxMetadata) await reader.cancel(); reader.releaseLock(); }
  return Buffer.concat(parts).toString('utf8');
}

function artifact(tool: InstallTool, link: string, page: string, label: string): ToolArtifact | undefined {
  try {
    const url = new URL(link, page);
    if (!isAllowedArtifactUrl(tool, url, url)) return;
    return { fileName: url.pathname.split('/').at(-1)!, url: url.href, label };
  } catch { return; }
}

function fromLinks(html: string, page: string, tool: InstallTool, matches: (name: string) => boolean, label: string) {
  for (const match of html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(["'])([^"']+)\1/gi)) {
    const found = artifact(tool, match[2], page, label);
    if (found && matches(found.fileName)) return found;
  }
}

function vesta(html: string, platform: string, arch: string, dev: boolean): Partial<ToolRelease> {
  const heading = dev ? 'development' : 'stable';
  const section = html.split(new RegExp('<h1[^>]*>\\s*Latest ' + heading + ' versions\\s*</h1>', 'i'))[1]?.split(/<h1\b/i)[0];
  if (!section) throw Error();
  const entries = [...section.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map(match => match[1]);
  const names = platform === 'darwin' ? ['VESTA.dmg'] : platform === 'win32' ?
    ({x64:['VESTA-win64.zip'],arm64:['VESTA-arm64.zip'],ia32:['VESTA.zip']}[arch] ?? []) :
    platform === 'linux' ? ({x64:['VESTA-gtk3-x86_64.tar.xz','VESTA-gtk3.tar.bz2'],arm64:['VESTA-gtk3-arm64.tar.xz']}[arch] ?? []) : [];
  let version: string | undefined;
  for (const entry of entries) {
    const v = entry.match(/\(ver\.\s*([0-9]+(?:\.[0-9]+){2}[a-z]?)\s*,/i)?.[1];
    if (!v || (!dev && !/^\d+(?:\.\d+){2}$/.test(v))) continue;
    version ??= v;
    const file = fromLinks(entry, vestaPage, 'vesta', name => names.includes(name), dev ? 'VESTA 开发版安装包' : 'VESTA 稳定版安装包');
    if (!file || !new URL(file.url).pathname.startsWith('/vesta/archives/' + (dev ? 'testing' : v) + '/')) continue;
    if (platform === 'darwin') {
      if (arch === 'arm64' && !/Apple Silicon|universal binary|ARM64/i.test(entry)) {
        return {version:v,note:dev ? missingFile : '官网将此稳定版标为 Intel 版。你可以切换到开发版，查看适用于 Apple Silicon 的安装包。'};
      }
      if (!['arm64','x64'].includes(arch) || (arch === 'x64' && !/Intel|universal binary/i.test(entry))) continue;
    }
    return {version:v,artifact:file,note:dev ? '这是开发版。请在官网下载页核对系统要求和许可。' : '官方下载页列有系统要求和许可。'};
  }
  return {version,note:missingFile};
}

function githubRelease(read: SourceReader, repository: string) {
  return read('https://api.github.com/repos/' + repository + '/releases/latest').then(text =>
    z.object({tag_name:z.string(),prerelease:z.literal(false),draft:z.literal(false),assets:z.array(z.object({
      name:z.string(), browser_download_url:z.string(), size:z.number().int().positive(), digest:z.string().nullable().optional(),
    }))}).parse(JSON.parse(text)));
}

async function conda(read: SourceReader, platform: string, arch: string): Promise<Partial<ToolRelease>> {
  const [engine, installer] = await Promise.allSettled([githubRelease(read,'conda/conda'), githubRelease(read,'conda-forge/miniforge')]);
  const result: Partial<ToolRelease> = {note:'版本对应 Conda 管理器。Miniforge 是包含 Conda 的独立发行版。'};
  if (engine.status === 'fulfilled' && /^\d+(?:\.\d+){2}$/.test(engine.value.tag_name)) result.version = engine.value.tag_name;
  if (installer.status === 'fulfilled' && /^\d+(?:\.\d+){2}-\d+$/.test(installer.value.tag_name)) {
    const rel = installer.value;
    const cpu = {arm64:platform === 'linux' ? 'aarch64' : 'arm64', x64:'x86_64', ppc64:'ppc64le',riscv64:'riscv64'}[arch];
    const os = {darwin:'MacOSX',linux:'Linux',win32:'Windows'}[platform];
    const extensions = {darwin:['pkg','sh'],linux:['sh'],win32:['exe']}[platform] ?? [];
    for (const ext of extensions) {
      const name = 'Miniforge3-' + rel.tag_name + '-' + os + '-' + cpu + '.' + ext;
      const asset = rel.assets.find(a => a.name === name);
      if (!asset || !asset.digest || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest)) continue;
      const file = artifact('conda',asset.browser_download_url,miniforgePage,'Miniforge ' + rel.tag_name);
      if (file?.fileName !== name || !new URL(file.url).pathname.includes('/download/' + rel.tag_name + '/')) continue;
      result.artifact = {...file,bytes:asset.size,sha256:asset.digest.slice(7)};
      break;
    }
  }
  if (!result.version) result.note += ' 此次未能核实 Conda 最新版本。';
  if (!result.artifact) result.note += ' ' + missingFile;
  return result;
}

function pypi(text: string, name: string, page: string): Partial<ToolRelease> {
  const {info,urls} = z.object({info:z.object({name:z.string(),version:z.string(),yanked:z.boolean().optional(),requires_python:z.string().nullable().optional()}),
    urls:z.array(z.object({filename:z.string(),url:z.string(),digests:z.object({sha256:z.string()}),size:z.number().int().positive(),
      packagetype:z.string(),yanked:z.boolean(),requires_python:z.string().nullable().optional()})),
  }).parse(JSON.parse(text));
  if (normalizeName(info.name) !== normalizeName(name) || info.yanked || !/^\d+(?:[.]\d+)*(?:[.]post\d+)?$/.test(info.version)) throw Error();
  for (const wheel of urls) {
    const tags = wheel.filename.split('-');
    if (wheel.yanked || wheel.packagetype !== 'bdist_wheel' || !/^([a-f\d]{64})$/i.test(wheel.digests.sha256) ||
      normalizeName(tags[0]) !== normalizeName(name) || tags[1] !== info.version || !/-(?:py2\.py3|py3)-none-any\.whl$/.test(wheel.filename)) continue;
    const file = artifact('pypi',wheel.url,page,'通用 Python 3 wheel');
    if (file?.fileName !== wheel.filename) continue;
    const required = wheel.requires_python || info.requires_python;
    const requirement = required && /^[\d\w.+*!,=<>()\s~-]{1,150}$/.test(required) ? '发行方要求 Python ' + required + '。' : '请核对目标环境的 Python 版本。';
    return {version:info.version,artifact:{...file,bytes:wheel.size,sha256:wheel.digests.sha256},note:requirement + ' 本次未核对目标解释器是否满足要求。如需安装依赖，可通过「配置到文件夹」创建项目环境。'};
  }
  return {version:info.version,note:'这个版本没有可直接推荐的通用 wheel。可到 PyPI 文件页按解释器和平台选择，或在项目环境中安装。'};
}

export async function resolveToolRelease(tool: InstallTool, distribution?: string, options: Options = {}): Promise<ToolRelease> {
  const platform = options.platform ?? process.platform, arch = options.arch ?? process.arch;
  const read: SourceReader = url => officialText(options.fetcher ?? fetch,url);
  const dev = options.channel === 'development';
  const pythonPage = 'https://www.python.org/downloads/' + ({darwin:'macos',win32:'windows'}[platform] ?? 'source') + '/';
  if (tool === 'pypi' && (!distribution || !packageName.test(distribution))) return {source:'PyPI',note:'请填写 PyPI 上的发行包名。'};
  if (tool === 'other') return {source:'待确认',note:'这个自定义工具尚未绑定官方发布源。可让助手协助核实发布方。'};
  const source: Record<Exclude<InstallTool,'other'>, {source:string;page:string}> = {
    vesta:{source:'VESTA · ' + (dev ? '官方开发版' : '官方稳定版'),page:vestaPage},
    ovito:{source:'OVITO · 官方稳定版',page:ovitoPage},
    conda:{source:'Conda 与 conda-forge',page:miniforgePage},
    python:{source:'Python.org',page:pythonPage},
    pypi:{source:'PyPI',page:'https://pypi.org/project/' + normalizeName(distribution ?? '') + '/#files'},
  };
  const base = source[tool];
  try {
    if (tool === 'vesta') return {...base,...vesta(await read(base.page),platform,arch,dev)};
    if (tool === 'conda') return {...base,...await conda(read,platform,arch)};
    if (tool === 'pypi') {
      const name = normalizeName(distribution!);
      return {...base,...pypi(await read('https://pypi.org/pypi/' + name + '/json'),name,base.page)};
    }
    const html = await read(base.page);
    if (tool === 'ovito') {
      const version = html.match(/Latest release:\s*OVITO\s+(\d+(?:\.\d+){2})\s*[(<]/i)?.[1];
      if (!version) throw Error();
      const suffix = {darwin:{arm64:'macos-arm64.dmg',x64:'macos-x86_64.dmg'},linux:{arm64:'aarch64.tar.xz',x64:'x86_64.tar.xz'},win32:{x64:'win64.exe'}}[platform] as Record<string,string>|undefined;
      const file = fromLinks(html,base.page,tool,name => name === 'ovito-basic-' + version + '-' + suffix?.[arch], 'OVITO Basic 安装包');
      return {...base,version,artifact:file,note:file ? '这是 OVITO Basic。OVITO Pro 可在官网选择。' : missingFile};
    }
    const version = html.match(/Latest Python 3 Release\s*-\s*Python\s+(3\.\d+\.\d+)\s*</i)?.[1];
    if (!version) throw Error();
    const file = fromLinks(html,base.page,tool,name => {
      if (platform === 'darwin' && ['arm64','x64'].includes(arch))
        return name.startsWith('python-' + version + '-macos') && /-macos(?:11|1[2-9]|[2-9]\d)\.pkg$/.test(name);
      return platform === 'win32' && name === 'python-' + version + ({arm64:'-arm64.exe',x64:'-amd64.exe',ia32:'.exe'}[arch] ?? 'none');
    }, 'Python 官方安装包');
    return {...base,version,artifact:file,note:file ? '下载前可在 Python 官网核对解释器的系统要求。' : missingFile};
  } catch {
    return {...base,note:'暂时无法核实官方发布信息，可打开发布页查看或稍后重新检查。'};
  }
}
