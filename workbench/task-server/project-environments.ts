import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, lstat, mkdir, realpath, stat } from 'node:fs/promises';
import { devNull } from 'node:os';
import { delimiter, dirname, isAbsolute, join, parse, relative } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { EnvironmentInput, EnvironmentPreview, ProjectRun } from '../src/tasks/project-setup.js';
import { defaultCandidates } from './local-tools-discovery.js';

const execute = promisify(execFile);
const absolutePath = z.string().min(1).max(4096).refine(path => isAbsolute(path) && !/[\x00-\x1f\x7f]/.test(path), '请选择本机的完整路径。');
const version = /^(?:v)?(?:\d+!)?\d+(?:\.\d+)*(?:[-_.]?(?:a|alpha|b|beta|c|rc|pre|preview)[-_.]?\d*)?(?:-\d+|[-_.]?(?:post|rev|r)[-_.]?\d*)?(?:[-_.]?dev[-_.]?\d*)?(?:\+[a-z\d]+(?:[-_.][a-z\d]+)*)?$/i;
const distribution = z.string().trim().min(1).max(180).refine(spec => {
  const [name, pinned, ...extra] = spec.split('==');
  return /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i.test(name) && !extra.length &&
    (pinned === undefined || version.test(pinned));
}, '请使用发行包名或固定版本，例如 numpy 或 numpy==2.2.0。');
const inputSchema = z.object({
  directory: absolutePath,
  name: z.string().trim().min(1).max(80).regex(/^\.?[A-Za-z0-9][A-Za-z0-9._-]*$/, '请为环境填写一个目录名，可用字母、数字、点、短横线和下划线。')
    .refine(n => !n.endsWith('.') && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(n), '请选择普通的本机目录名。'),
  kind: z.enum(['venv', 'conda']), executable: absolutePath.optional(), packages: z.array(distribution).max(60)
    .refine(specs => new Set(specs.map(s => s.split('==')[0].toLowerCase().replace(/[-_.]+/g, '-'))).size === specs.length,
      '同一个发行包只需选择一次。'),
}).strict();

type Runner = (file: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv }) => Promise<string>;
const defaultRunner: Runner = async (file, args, options) => {
  const result = await execute(file, args, { ...options, timeout: 30 * 60_000, killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024, windowsHide: true });
  return result.stdout;
};

async function identify(path: string) {
  const canonical = await realpath(path);
  const info = await stat(canonical, { bigint: true });
  return { canonical, dev: info.dev, ino: info.ino, directory: info.isDirectory() };
}
type Identity = Awaited<ReturnType<typeof identify>>;
function unchanged(a: Identity, b: Identity) {
  return relative(a.canonical, b.canonical) === '' && a.dev === b.dev && a.ino === b.ino;
}
async function chooseExecutable(input: EnvironmentInput) {
  const defaults = defaultCandidates();
  const candidates = input.executable ? [input.executable] : input.kind === 'venv' ? defaults.python : defaults.conda ?? [];
  for (const path of candidates) {
    try {
      if (!(await stat(path)).isFile()) continue;
      await access(path, constants.X_OK);
      return path;
    } catch { /* Continue through installed candidates. */ }
  }
  throw Error('未找到可执行的' + (input.kind === 'venv' ? ' Python 3' : ' Conda') + '。请指定已安装程序的完整路径。');
}
async function requireUnused(target: string) {
  try { await lstat(target); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
  throw Error('目标已存在，请为新环境换一个名称。');
}

const sourceVariables = ['INDEX_URL', 'EXTRA_INDEX_URL', 'NO_INDEX', 'FIND_LINKS', 'TRUSTED_HOST', 'CERT', 'CLIENT_CERT', 'PROXY', 'TIMEOUT', 'RETRIES'];
function processEnvironment() {
  const env = { ...process.env };
  // An inherited pip target, prefix, or user installation would put packages outside this environment.
  for (const key of Object.keys(env)) {
    if ((/^PIP_/i.test(key) && !sourceVariables.includes(key.toUpperCase().slice(4)))
        || /^PYTHON(HOME|PATH|USERBASE|STARTUP)$/i.test(key) || key === '__PYVENV_LAUNCHER__') delete env[key];
  }
  env.PIP_CONFIG_FILE = devNull;
  return env;
}
function errorDetail(error: unknown) {
  // Package managers may print private index URLs or credentials. Use only recognizable diagnostics.
  const stderr = String((error as {stderr?: unknown})?.stderr ?? '');
  if (/No matching distribution|Could not find a version|PackagesNotFoundError/i.test(stderr)) return '未找到所选软件包或版本，请检查包名、版本及本机软件源。';
  if (/CERTIFICATE_VERIFY_FAILED|ProxyError|ConnectionError|Network is unreachable|Could not fetch URL/i.test(stderr)) return '无法连接软件源，请检查网络或本机代理。';
  if (/No space left on device|Disk quota exceeded/i.test(stderr)) return '可用磁盘空间不足。';
  if (/ensurepip|No module named venv/i.test(stderr)) return '所选 Python 缺少 venv 或 ensurepip，请选择完整的 Python 3 安装。';
  if ((error as NodeJS.ErrnoException)?.code === 'EACCES') return '无法写入所选目录或运行所选程序。';
  return '请检查创建工具、软件包兼容性及网络。';
}

type SavedPreview = {
  plan: EnvironmentPreview; input: EnvironmentInput; project: Identity; executable: Identity; expires: number;
};
const inspectPrefix = 'import sys; print(sys.prefix if sys.version_info.major == 3 else "")';
const readPipSources = [
  'import ast, json, subprocess, sys',
  'raw = subprocess.check_output([sys.executable, "-I", "-m", "pip", "config", "list"], text=True)',
  'settings = {}',
  'for line in raw.splitlines():',
  '    key, sep, value = line.partition("=")',
  '    if sep and key.split(".", 1)[0] in ("global", "install"): settings[key] = ast.literal_eval(value)',
  'sources = {}',
  'for scope in ("global", "install"):',
  '    for name in sys.argv[1:]:',
  '        key = scope + "." + name.lower().replace("_", "-")',
  '        if key in settings: sources[name] = settings[key]',
  'print(json.dumps(sources))',
].join('\n');

export function createProjectEnvironmentManager(run: Runner = defaultRunner) {
  const previews = new Map<string, SavedPreview>();
  const runs = new Map<string, ProjectRun>();
  const starting = new Map<string, Promise<ProjectRun>>();

  async function preview(raw: unknown): Promise<EnvironmentPreview> {
    const input = inputSchema.parse(raw);
    const project = await identify(input.directory);
    if (!project.directory) throw Error('请选择现有的项目文件夹。');
    await access(project.canonical, constants.W_OK);
    const target = join(project.canonical, input.name);
    await requireUnused(target);
    const file = await chooseExecutable(input);
    const executable = await identify(file);
    for (const [id, item] of previews) if (item.expires <= Date.now()) previews.delete(id);
    if (previews.size >= 128) previews.delete(previews.keys().next().value!);
    const plan: EnvironmentPreview = { id: randomUUID(), target, kind: input.kind, packages: input.packages, executable: file };
    previews.set(plan.id, { plan, input, project, executable, expires: Date.now() + 10 * 60_000 });
    return structuredClone(plan);
  }

  async function build(saved: SavedPreview, job: ProjectRun, targetIdentity: Identity) {
    const { target, kind, executable, packages } = saved.plan;
    const env = processEnvironment();
    const options = { cwd: parse(target).root, env };
    try {
      if (kind === 'venv') await run(executable, ['-I', '-m', 'venv', target], options);
      else await run(executable, ['create', '--yes', '--quiet', '--no-default-packages', '--prefix', target, 'python', 'pip'], options);
      job.stage = '验证项目解释器';
      if (!unchanged(targetIdentity, await identify(target))) throw Error('环境目录发生变化。');
      const python = join(target, process.platform === 'win32' ? (kind === 'conda' ? 'python.exe' : 'Scripts/python.exe') : 'bin/python');
      const prefix = (await run(python, ['-I', '-c', inspectPrefix], options)).trim();
      if (!isAbsolute(prefix) || !unchanged(targetIdentity, await identify(prefix))) throw Error('解释器指向了其他环境。');
      if (packages.length) {
        job.stage = '读取 pip 软件源设置';
        const sourceEnv = { ...env };
        if (process.env.PIP_CONFIG_FILE === undefined) delete sourceEnv.PIP_CONFIG_FILE;
        else sourceEnv.PIP_CONFIG_FILE = process.env.PIP_CONFIG_FILE;
        const sources = JSON.parse(await run(python, ['-I', '-c', readPipSources, ...sourceVariables], { ...options, env: sourceEnv }));
        for (const key of sourceVariables) {
          if (typeof sources[key] === 'string' && env['PIP_' + key] === undefined) env['PIP_' + key] = sources[key];
        }
        job.stage = '安装所选软件包';
        env.PATH = dirname(python) + delimiter + (env.PATH ?? '');
        if (kind === 'venv') env.VIRTUAL_ENV = target;
        else env.CONDA_PREFIX = target;
        await run(python, ['-I', '-m', 'pip', '--disable-pip-version-check', '--no-input', 'install', '--progress-bar', 'off', '--prefix', target, ...packages], options);
      }
      job.interpreter = python;
      job.status = 'succeeded';
      job.stage = '环境已就绪';
    } catch (error) {
      job.status = 'failed';
      job.error = job.stage + '失败。' + (job.stage === '验证项目解释器' ? '无法确认这是目标文件夹中的独立 Python 3 环境。' : errorDetail(error)) +
        ' 已保留环境目录，可换一个新名称重试。';
    }
  }

  async function reserve(id: string): Promise<ProjectRun> {
    const saved = previews.get(id);
    previews.delete(id);
    if (!saved || saved.expires <= Date.now()) throw Error('预览已过期或已确认，请重新预览。');
    if (!unchanged(saved.project, await identify(saved.input.directory)) || !unchanged(saved.executable, await identify(saved.plan.executable))) {
      throw Error('项目目录或创建工具已发生变化，请重新预览。');
    }
    try { await mkdir(saved.plan.target, { mode: 0o700 }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw Error('目标已存在或正在创建，请重新选择环境名称。');
      throw error;
    }
    const target = await identify(saved.plan.target);
    if (relative(saved.plan.target, target.canonical) !== '' || !unchanged(saved.project, await identify(saved.input.directory))) throw Error('项目目录已变化，请重新选择项目。');
    const job: ProjectRun = { id, status: 'running', stage: '创建独立环境', target: saved.plan.target };
    if (runs.size >= 100) {
      for (const [oldId, old] of runs) if (old.status !== 'running') { runs.delete(oldId); break; }
    }
    runs.set(job.id, job);
    void build(saved, job, target);
    return { ...job };
  }
  function get(id: string) { const job = runs.get(id); return job ? { ...job } : undefined; }
  async function start(id: string): Promise<ProjectRun> {
    const current = get(id);
    if (current) return current;
    const pending = starting.get(id);
    if (pending) return pending;
    const operation = reserve(id);
    starting.set(id, operation);
    try { return await operation; }
    finally { starting.delete(id); }
  }
  return { preview, start, get, activeCount: () => new Set([...starting.keys(), ...[...runs.values()].filter(job => job.status === 'running').map(job => job.id)]).size };
}
