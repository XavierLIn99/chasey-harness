import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { join, parse, sep } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { PersonalCheck } from '../src/tasks/personal-checks.js';
import { personalCheckIdSchema, presetViewer } from '../src/tasks/personal-checks.js';
import type { LocalToolsState } from '../src/tasks/local-tools.js';
import type { InstalledTool, InstallTool, ToolInstallQuery, ToolInstallReport } from '../src/tasks/tool-install.js';
import { availablePythonEnvironments, inspectPersonalChecks } from './local-tools-discovery.js';
import { resolveToolRelease } from './tool-release-sources.js';

const execute = promisify(execFile);
const schema = z.object({
  tool: z.enum(['vesta','ovito','python','conda','pypi','other']),
  checkId: personalCheckIdSchema.optional(),
  distribution: z.string().trim().min(1).max(180).regex(/^[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?$/, '请输入 PyPI 发行包名。').optional(),
  channel: z.enum(['stable','development']).optional(),
}).strict();
const names = { vesta: 'VESTA', ovito: 'OVITO', python: 'Python', conda: 'Conda' };
function kindFor(item: PersonalCheck): InstallTool {
  if (item.kind === 'python') return 'pypi';
  if (item.kind === 'interpreter') return 'python';
  if (item.kind === 'conda') return 'conda';
  return presetViewer(item) ?? 'other';
}
const safeVersion = (version: string | undefined) =>
  version && /^[0-9A-Za-z][0-9A-Za-z. +_!()-]{0,75}$/.test(version.trim()) ? version.trim() : undefined;

// Older VESTA bundles omit their marketing version. Its file writer and reader both
// embed the application version; require agreement before reporting it.
async function legacyVestaVersion(bundle: string) {
  try {
    const root = await realpath(bundle);
    const binary = await realpath(join(root,'Contents/MacOS/VESTA'));
    if (!binary.startsWith(root + sep)) return;
    const info = await stat(binary);
    if (!info.isFile() || info.size > 200 * 1024 ** 2) return;
    const writer = new Set<string>(), reader = new Set<string>();
    let tail = '';
    for await (const chunk of createReadStream(binary, {highWaterMark:512 * 1024})) {
      const text = tail + (chunk as Buffer).toString('latin1');
      for (const hit of text.matchAll(/Created by VESTA v%s[\r\n]*\x00+(\d+\.\d+\.\d+[a-z]?)\x00/g)) writer.add(hit[1]);
      for (const hit of text.matchAll(/file format not supported by VESTA ver\. (\d+\.\d+\.\d+[a-z]?)\.[\r\n]/g)) reader.add(hit[1]);
      tail = text.slice(-128);
    }
    const [version] = writer;
    return writer.size === 1 && reader.size === 1 && reader.has(version) ? version : undefined;
  } catch { return; }
}

async function bundleVersion(path: string, tool: InstallTool) {
  if (process.platform !== 'darwin' || !path.toLowerCase().endsWith('.app')) return;
  const metadata = join(path,'Contents/Info.plist');
  try {
    const result = await execute('/usr/bin/plutil', ['-extract','CFBundleShortVersionString','raw','-o','-',metadata], {timeout:3000,maxBuffer:4096});
    return safeVersion(result.stdout);
  } catch { /* Some apps only record an internal build number. */ }
  if (tool === 'vesta') return legacyVestaVersion(path);
}

const readDistribution = [
  'import json,sys',
  'from importlib.metadata import version,PackageNotFoundError',
  'try: print(json.dumps(version(sys.argv[1])))',
  'except PackageNotFoundError: print("null")',
].join('\n');

async function installedDistribution(distribution: string, check: PersonalCheck | undefined, settings: LocalToolsState): Promise<InstalledTool> {
  // Distribution and import names can differ (e.g. scikit-learn and sklearn).
  const paths = check?.path ? [check.path] : (await availablePythonEnvironments(settings)).map(item => item.path).slice(0,8);
  let completed = 0;
  for (let i=0; i<paths.length; i+=3) {
    const observed = await Promise.all(paths.slice(i,i+3).map(async path => {
      try {
        const { stdout } = await execute(path, ['-E','-B','-c',readDistribution,distribution], {cwd:parse(path).root,timeout:3000,maxBuffer:4096});
        const version: unknown = JSON.parse(stdout);
        if (version === null) { completed++; return; }
        if (typeof version === 'string' && safeVersion(version)) return { status:'found' as const, version:version.trim(), path, message:'已从该 Python 环境读取发行包元数据。' };
      } catch { /* An unavailable interpreter does not establish absence. */ }
    }));
    const found = observed.find(x=>x !== undefined);
    if (found) return found;
  }
  const complete = completed > 0 && completed === paths.length;
  return { status:complete?'missing':'unchecked', path:check?.path, message:complete ? '在已检查的 ' + completed + ' 个 Python 环境中未找到这个发行包。' : '未能在可检查的 Python 环境中确认这个发行包。' };
}

async function localFact(query: ToolInstallQuery, selected: PersonalCheck | undefined, state: LocalToolsState): Promise<InstalledTool> {
  if (query.tool === 'pypi') return installedDistribution(query.distribution!, selected, state);
  const check = selected ?? { id: query.tool, name: names[query.tool as keyof typeof names], kind: query.tool === 'conda' ? 'conda' : query.tool === 'python' ? 'interpreter' : 'app' };
  const [result] = (await inspectPersonalChecks([check], state)).items;
  const version = result.version ?? (result.kind === 'app' && result.status === 'found' && result.path ? await bundleVersion(result.path, query.tool) : undefined);
  return { status:result.status, path:result.path, version, message:result.message };
}

export function compareToolVersions(installed: InstalledTool, latest?: string) {
  if (installed.status === 'missing') return '在已检查的位置还没有找到这个工具。';
  if (installed.status !== 'found' || !installed.version || !latest) return '版本信息不足，暂时无法比较。';
  const a = installed.version.trim(), b = latest.trim();
  if (a === b) return '本机版本与所查发行版本相同。';
  if (!/^\d+(?:\.\d+)*$/.test(a) || !/^\d+(?:\.\d+)*$/.test(b)) return '版本标记不同，请结合发布渠道核对。';
  const aa = a.split('.').map(BigInt), bb = b.split('.').map(BigInt);
  for (let i=0; i<Math.max(aa.length,bb.length);i++) {
    if ((aa[i]??0n) < (bb[i]??0n)) return '发行方提供了更新的版本。';
    if ((aa[i]??0n) > (bb[i]??0n)) return '本机版本高于所查发行版本。';
  }
  return '本机版本与所查发行版本相同。';
}

export function toolInstallReports(resolveRelease = resolveToolRelease) {
  const reports = new Map<string, ToolInstallReport>();
  async function inspect(raw: unknown, items: PersonalCheck[], settings: LocalToolsState) {
    const input = schema.parse(raw);
    const selected = input.checkId ? items.find(item => item.id === input.checkId) : undefined;
    if (input.checkId && (!selected || kindFor(selected) !== input.tool)) throw Error('个人检查项已变更，请重新选择。');
    if ((input.tool === 'pypi') !== !!input.distribution) throw Error('请为 Python 库指定公开的 PyPI 发行包名。');
    if (input.channel && input.tool !== 'vesta') throw Error('该工具不支持切换发布渠道。');
    if (input.tool === 'other' && !selected) throw Error('请从个人检查清单选择应用。');
    const [installed, release] = await Promise.all([localFact(input,selected,settings),resolveRelease(input.tool,input.distribution,{channel:input.channel})]);
    const report: ToolInstallReport = {
      id: randomUUID(),name:selected?.name ?? (input.tool === 'pypi' ? input.distribution! : names[input.tool as keyof typeof names]),
      tool:input.tool, ...(input.tool === 'vesta' && { channel:input.channel ?? 'stable' }), distribution:input.distribution, platform:process.platform, arch:process.arch,
      checkedAt:new Date().toISOString(), installed, release, comparison:compareToolVersions(installed, release.version),
    };
    if (reports.size >= 64) reports.delete(reports.keys().next().value!);
    reports.set(report.id, report);
    return report;
  }
  function get(id: string) {
    const report = reports.get(id);
    if (!report || Date.now() - Date.parse(report.checkedAt) > 30*60_000) throw Error('这次版本检查已过期，请重新查询。');
    return report;
  }
  return {inspect,get};
}
