import { execFile } from 'node:child_process';
import { publishExclusiveOnMac } from './publish-macos.js';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdtemp, readdir, readlink, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import type { ProjectAppInput, ProjectAppPreview, ProjectRun } from '../src/tasks/project-setup.js';

const execute = promisify(execFile);
const lifetime = 30 * 60_000;
const resultLimit = 64;

function within(parent: string, child: string) {
  const rest = relative(parent, child);
  return !rest || (rest !== '..' && !rest.startsWith('..' + sep) && !isAbsolute(rest));
}
function validPath(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && isAbsolute(value) && !/[\0-\x1f\x7f]/u.test(value);
}
async function existing(path: string) {
  try { return await lstat(path, { bigint: true }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e; }
}

async function identifyDirectory(path: string) {
  const canonical = await realpath(path);
  const info = await stat(canonical, { bigint: true });
  if (!info.isDirectory()) throw Error('请选择已有的本机文件夹。');
  return { path:canonical, identity:info.dev + ':' + info.ino };
}

async function verifyPlacement(source: Awaited<ReturnType<typeof identifyDirectory>>, directory: string, target: string) {
  if (within(source.path, target) || within(target, source.path)) throw Error('来源应用与目标应用不能相同或互相包含。');
  // A case-insensitive volume or another mount alias can spell the same ancestor differently.
  for (let current = directory; ; current = dirname(current)) {
    const info = await stat(current, { bigint: true });
    if (info.dev + ':' + info.ino === source.identity) throw Error('目标目录位于来源应用内，请选择其他位置。');
    if (dirname(current) === current) break;
  }
  if (await existing(target)) throw Error('目标已有同名项目，请选择其他目录。');
  await access(directory, constants.W_OK | constants.X_OK);
}

async function verifyBundle(path: string) {
  const plist = await realpath(join(path, 'Contents/Info.plist')).catch(() => '');
  if (!plist || !within(path, plist)) throw Error('应用包缺少有效的 Info.plist。');
  let metadata;
  try {
    const { stdout } = await execute('/usr/bin/plutil', ['-convert','json','-o','-',plist], { timeout:5000, maxBuffer:1024 * 1024 });
    metadata = JSON.parse(stdout);
  } catch { throw Error('无法读取来源应用的信息。'); }
  const name = metadata?.CFBundleExecutable;
  if (typeof name !== 'string' || name !== basename(name) || !name || name === '.' || name === '..' ||
    metadata.CFBundlePackageType && metadata.CFBundlePackageType !== 'APPL') throw Error('请选择标准的 macOS 应用包。');
  try {
    const executable = await realpath(join(path,'Contents/MacOS',name));
    if (!within(path,executable) || !(await stat(executable)).isFile()) throw Error();
    await access(executable, constants.X_OK);
  } catch { throw Error('应用包的主程序缺失或不可执行。'); }
}

// Sign the file identities and change times without opening arbitrary resources or following links.
// ctime also catches changes to file permissions, extended attributes and resource forks on macOS.
async function fingerprint(source: string) {
  const hash = createHash('sha256');
  const pending = [''];
  while (pending.length) {
    const name = pending.pop()!;
    const path = join(source,name);
    const info = await lstat(path, { bigint:true });
    if (!info.isDirectory() && !info.isFile() && !info.isSymbolicLink()) throw Error('来源应用包含不支持的特殊文件。');
    hash.update(JSON.stringify([name, info.dev.toString(), info.ino.toString(), info.mode.toString(), info.size.toString(),
      info.mtimeNs.toString(), info.ctimeNs.toString(), info.isSymbolicLink() ? await readlink(path) : null]) + '\n');
    if (info.isDirectory()) {
      const children = await readdir(path);
      for (const child of children.sort().reverse()) pending.push(join(name,child));
    }
  }
  return hash.digest('hex');
}

type Plan = { preview:ProjectAppPreview; input:ProjectAppInput; sourceId:string; directoryId:string; signature:string; created:number };
async function resolveInput(input: ProjectAppInput) {
  if (process.platform !== 'darwin') throw Error('复制 .app 仅支持 macOS。');
  if (!validPath(input?.source) || !validPath(input?.directory) || !/\.app\/?$/i.test(input.source))
    throw Error('请选择来源 .app 和目标文件夹的完整路径。');
  const source = await identifyDirectory(input.source);
  if (!/\.app$/i.test(source.path)) throw Error('请选择实际的 .app 应用包。');
  const directory = await identifyDirectory(input.directory);
  const target = join(directory.path, basename(source.path));
  await verifyPlacement(source, directory.path, target);
  return { source, directory, target };
}

async function checkPlan(plan: Plan) {
  const {source, directory, target} = await resolveInput(plan.input);
  if (source.path !== plan.preview.source || target !== plan.preview.target || source.identity !== plan.sourceId ||
    directory.identity !== plan.directoryId || await fingerprint(source.path) !== plan.signature)
    throw Error('来源应用或目标目录已变化，请重新预览。');
  return directory.path;
}

export function createProjectAppManager() {
  const plans = new Map<string,Plan>();
  const runs = new Map<string,ProjectRun>();
  const targets = new Set<string>();
  function prune() {
    const now = Date.now();
    for (const [id,plan] of plans) if (now - plan.created > lifetime) plans.delete(id);
    if (runs.size >= resultLimit) for (const [id,run] of runs) {
      if (run.status !== 'running') runs.delete(id);
      if (runs.size < resultLimit) break;
    }
  }
  async function preview(input: ProjectAppInput): Promise<ProjectAppPreview> {
    prune();
    if (plans.size >= resultLimit) throw Error('待确认的预览过多，请稍后重新预览。');
    const {source, directory, target} = await resolveInput(input);
    await verifyBundle(source.path);
    const signature = await fingerprint(source.path);
    const value = {id:randomUUID(), source:source.path, target, name:basename(source.path)};
    plans.set(value.id, {preview:value,input:{...input},created:Date.now(),sourceId:source.identity,directoryId:directory.identity,signature});
    return {...value};
  }

  async function copy(plan: Plan, run: ProjectRun) {
    let staging: string | undefined;
    let stagingIdentity: string | undefined;
    try {
      const directory = await checkPlan(plan);
      staging = await mkdtemp(join(directory,'.chasey-app-'));
      stagingIdentity = (await identifyDirectory(staging)).identity;
      const stagedApp = join(staging, plan.preview.name);
      run.stage = '正在复制应用';
      await execute('/usr/bin/ditto', ['--rsrc','--extattr','--acl','--qtn',plan.preview.source,stagedApp],
        { timeout:30 * 60_000, killSignal:'SIGKILL',maxBuffer:65536 });
      run.stage = '正在核对并放入目标目录';
      await verifyBundle(stagedApp);
      await checkPlan(plan);
      await publishExclusiveOnMac(stagedApp, run.target);
      run.status = 'succeeded'; run.stage = '应用已就位';
    } catch (error) {
      run.status = 'failed'; run.stage = '复制未完成';
      run.error = error instanceof Error ? error.message : '无法复制应用。';
    } finally {
      if (staging && stagingIdentity) {
        const info = await existing(staging).catch(() => undefined);
        if (info?.isDirectory() && info.dev + ':' + info.ino === stagingIdentity)
          await rm(staging,{recursive:true,force:true}).catch(() => { /* Never remove another path to recover cleanup. */ });
      }
      targets.delete(run.target);
    }
  }
  async function start(id: string): Promise<ProjectRun> {
    prune();
    const previous = runs.get(id);
    if (previous) return {...previous};
    const plan = plans.get(id);
    if (!plan) throw Error('预览已过期，请重新选择应用和目录。');
    if (targets.has(plan.preview.target)) throw Error('此目标正在复制，请等待完成。');
    if (targets.size >= 4) throw Error('已有四项复制正在进行，请稍后重试。');
    const run: ProjectRun = {id,status:'running',stage:'正在核对预览',target:plan.preview.target};
    plans.delete(id); runs.set(id,run); targets.add(run.target);
    void copy(plan,run);
    return {...run};
  }
  return {preview, start, get(id:string) { const run=runs.get(id); return run ? {...run} : undefined; },
    activeCount() { return targets.size; }};
}
