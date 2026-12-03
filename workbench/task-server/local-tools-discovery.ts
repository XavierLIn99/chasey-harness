import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import { access, opendir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, normalize, parse } from 'node:path';
import { promisify } from 'node:util';
import type { LocalTool, LocalToolsState } from '../src/tasks/local-tools.js';
import { localToolDiscoveryInputSchema, type LocalToolDiscovery, type LocalToolDiscoveryInput, type LocalToolDiscoveryItem } from '../src/tasks/local-tool-discovery.js';
import { inspectTool, probeLocalPython } from './local-tools.js';
import { personalCheckSchema, presetViewer, type PersonalCheck, type PersonalCheckReport, type PersonalCheckResult } from '../src/tasks/personal-checks.js';

type AppKey = 'ovito' | 'vesta';
type Candidates = { apps: Record<AppKey, string[]>; python: string[]; envDirectories?: string[]; conda?: string[] };
const viewers: AppKey[] = ['ovito', 'vesta'];
const libraries = ['ase', 'pymatgen'] as const;
const names = { ovito: 'OVITO', vesta: 'VESTA', ase: 'ASE', pymatgen: 'pymatgen' };
const unique = (paths: string[]) => [...new Set(paths.filter(isAbsolute).map(normalize))];
const execute = promisify(execFile);

export function defaultCandidates(): Candidates {
  const user = homedir(), mac = process.platform === 'darwin', windows = process.platform === 'win32';
  const installationBins = ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', '/opt/local/bin', '/bin', join(user, '.local/bin')];
  const condaRoots = ['miniconda3', 'anaconda3', 'miniforge3', 'mambaforge'].flatMap(name => [join(user, name), join('/opt', name)]);
  const activeRoots = [process.env.VIRTUAL_ENV, process.env.CONDA_PREFIX].filter((p): p is string => !!p && isAbsolute(p));
  const activeBins = activeRoots.flatMap(p => windows ? [p, join(p, 'Scripts')] : [join(p, 'bin')]);
  const knownBins = windows
    ? [...activeBins, ...['Python313','Python312','Python311','Python310','Python314'].flatMap(n => process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA, 'Programs/Python', n)] : []),
       ...['miniconda3', 'anaconda3', 'miniforge3'].map(n => join(user, n))]
    : [...activeBins, ...installationBins, ...condaRoots.map(p => join(p, 'bin'))];
  // Only reorder known installation roots using PATH; never execute a project's bin or node_modules/.bin.
  const known = new Set(unique(knownBins));
  const pathBins = (process.env.PATH ?? '').split(delimiter).filter(p => isAbsolute(p) && known.has(normalize(p)));
  const bins = unique([...activeBins, ...pathBins, ...knownBins]);
  const apps: Candidates['apps'] = { ovito: [], vesta: [] };
  for (const key of viewers) {
    const name = names[key];
    if (mac) {
      const bundles = key === 'ovito'
        ? ['Ovito.app', 'OVITO.app', 'ovito.app', 'OVITO Basic.app', 'OVITO Pro.app', 'OVITO/OVITO.app']
        : ['VESTA.app', 'Vesta.app', 'vesta.app', 'VESTA/VESTA.app'];
      apps[key].push(...[join(user, 'Applications'), '/Applications'].flatMap(p => bundles.map(n => join(p, n))));
    } else if (windows) {
      for (const base of [process.env.ProgramFiles, process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs')]) {
        if (base) apps[key].push(join(base, name, name + '.exe'), join(base, name, 'bin', key + '.exe'));
      }
    }
    apps[key].push(...bins.flatMap(dir => windows ? [join(dir, key + '.exe')] : [join(dir, key), join(dir, name)]));
  }
  return {
    apps, python: bins.flatMap(dir => windows ? [join(dir, 'python.exe')] : [join(dir, 'python3'), join(dir, 'python')]),
    envDirectories: unique([join(user, '.conda/envs'), ...condaRoots.map(dir => join(dir, 'envs'))]),
    conda: unique([
      ...bins.map(dir => join(dir, windows ? 'conda.exe' : 'conda')),
      ...condaRoots.flatMap(dir => windows ? [join(dir,'Scripts','conda.exe')] : [join(dir,'bin','conda'),join(dir,'condabin','conda')]),
    ]),
  };
}

function matchesApp(tool: LocalTool, key: AppKey) {
  if (tool.kind !== 'app') return false;
  const terms = [tool.name, tool.id, basename(tool.path)];
  return terms.some(value => value.toLowerCase().split(/[\s._-]/)[0] === key);
}

function viewerName(value: unknown, key: AppKey) {
  if (typeof value !== 'string') return false;
  const name = value.toLowerCase().replace(/\.exe$/, '').replace(/[\s_-]+/g, '');
  return key === 'ovito' ? ['ovito','ovitobasic','ovitopro'].includes(name) : name === 'vesta';
}

async function matchesViewer(path: string, key: AppKey) {
  try {
    if (!path.toLowerCase().endsWith('.app')) return viewerName(basename(await realpath(path)), key);
    if (process.platform !== 'darwin') return false;
    const {stdout} = await execute('/usr/bin/plutil', ['-convert','json','-o','-',join(path,'Contents/Info.plist')], {
      timeout:2000, maxBuffer:256 * 1024,
    });
    const plist = JSON.parse(stdout);
    const executable = plist.CFBundleExecutable;
    if (typeof executable !== 'string' || basename(executable) !== executable || !executable || executable === '..') return false;
    const fields = [executable, plist.CFBundleName, plist.CFBundleDisplayName];
    const idMatches = typeof plist.CFBundleIdentifier === 'string'
      && viewerName(plist.CFBundleIdentifier.split('.').at(-1), key);
    if (!idMatches && !fields.some(value => viewerName(value, key))) return false;
    const target = join(path, 'Contents/MacOS', executable);
    if (!(await stat(target)).isFile()) return false;
    await access(target, constants.X_OK);
    return true;
  } catch { return false; }
}

async function checkApp(key: AppKey, selected: string | undefined, settings: LocalToolsState, defaults: Candidates): Promise<LocalToolDiscoveryItem> {
  const item = { key, name: names[key], kind: 'app' as const };
  const registered = settings.tools.filter(t => matchesApp(t, key)).map(t => t.path).slice(0, 16);
  const paths = selected ? [selected] : unique([...registered, ...defaults.apps[key]]);
  for (const path of paths) {
    if (!isAbsolute(path)) continue;
    const result = await inspectTool({ id: key, name: item.name, kind: 'app', path });
    if (!result.ok) continue;
    if (await matchesViewer(path,key)) return { ...item, status: 'found', path, message: `已确认 ${item.name} 的应用信息。` };
    if (selected) return { ...item, status:'unchecked', path, message: `无法确认为 ${item.name}，请选择对应的应用或可执行文件。` };
  }
  return { ...item, status: 'missing', ...(selected && {path: selected}),
    message: selected ? '所选位置未找到可用应用。' : '已登记的位置和常用安装目录中未找到。' };
}

async function existingPythons(paths: string[]) {
  const candidates = await Promise.all(unique(paths).map(async path => {
    try {
      if (!(await stat(path)).isFile()) return;
      await access(path, constants.X_OK);
      // Aliases in the same bin directory usually share one interpreter; distinct venvs can link to the same binary.
      const [dir, binary] = await Promise.all([realpath(dirname(path)), realpath(path)]);
      return {path, identity: dir + '\0' + binary};
    } catch { return; }
  }));
  const seen = new Set<string>();
  return candidates.flatMap(candidate => {
    if (!candidate || seen.has(candidate.identity)) return [];
    seen.add(candidate.identity); return [candidate.path];
  });
}

async function condaExecutables(directory: string) {
  const found: string[] = [];
  try {
    const entries = await opendir(directory);
    let count = 0;
    for await (const entry of entries) {
      if (++count > 64) break;
      if (!entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink())) {
        found.push(join(directory, entry.name, process.platform === 'win32' ? 'python.exe' : 'bin/python'));
      }
    }
  } catch { /* Conda is optional. */ }
  return found.sort();
}

function environmentName(executable: string) {
  const bin = dirname(executable);
  if (['/bin', '/usr/bin'].includes(bin)) return '系统 Python';
  if (bin === '/opt/homebrew/bin') return 'Homebrew';
  if (bin === '/usr/local/bin') return '/usr/local';
  const prefix = /^(bin|scripts)$/i.test(basename(bin)) ? dirname(bin) : bin;
  return basename(prefix) || executable;
}

async function pythonOptions(settings: LocalToolsState, defaults: Candidates, first: string[] = []) {
  const saved = settings.tools.filter(tool => tool.kind === 'python').slice(0, 32);
  const named = (await Promise.all((defaults.envDirectories ?? []).map(condaExecutables))).flat().slice(0, 64);
  const paths = await existingPythons([...first, ...saved.map(tool => tool.path), ...defaults.python, ...named]);
  return paths.map(path => ({ path, label: environmentName(path) }));
}

export function availablePythonEnvironments(settings: LocalToolsState) {
  return pythonOptions(settings, defaultCandidates());
}

type Probe = Awaited<ReturnType<typeof probeLocalPython>>;

async function checkPythons(checks: PersonalCheck[], settings: LocalToolsState, defaults: Candidates) {
  // Keep explicitly pinned interpreters exact; auto discovery alone should enumerate other environments.
  const auto = checks.some(check => !check.path);
  const pinned = checks.flatMap(check => check.path ? [check.path] : []);
  const options = auto ? await pythonOptions(settings, defaults) :
    (await existingPythons(pinned)).map(path => ({ path, label: environmentName(path) }));
  const available = new Set(options.map(option => option.path));
  const targets = new Map<string, string[]>();
  const modules = new Map<string, Set<string>>();
  for (const check of checks) {
    const preferred = settings.tools.filter(tool => tool.kind === 'python' && tool.module === check.module)
      .map(tool => normalize(tool.path)).filter(path => available.has(path));
    const paths = check.path ? [normalize(check.path)] : unique([...preferred, ...available]).slice(0, 8);
    targets.set(check.id, paths);
    for (const path of paths) {
      if (!modules.has(path)) modules.set(path, new Set());
      if (check.module) modules.get(path)!.add(check.module);
    }
  }

  const reports = new Map<string, Probe>();
  const probes = [...modules];
  for (let offset = 0; offset < probes.length; offset += 3) {
    await Promise.all(probes.slice(offset, offset + 3).map(async ([path, names]) => {
      reports.set(path, await probeLocalPython(path, [...names], 3500));
    }));
  }
  const items = checks.map((check): PersonalCheckResult => {
    const paths = targets.get(check.id)!;
    const attempted = paths.filter(path => reports.get(path));
    const match = attempted.find(path => !check.module || reports.get(path)!.modules[check.module].found);
    if (match) {
      const report = reports.get(match)!;
      const version = check.module && report.modules[check.module].version;
      const message = check.module ? `Python ${report.python} 可找到 ${check.module}${version ? ' ' + version : ''}。` :
        `已确认 Python ${report.python} 解释器。`;
      return { ...check, path: check.path ?? match, status: 'found', version: check.module ? version || undefined : report.python, message };
    }
    if (attempted.length > 0 && attempted.length === paths.length) {
      return { ...check, path: check.path ?? (attempted.length === 1 ? attempted[0] : undefined), status: 'missing',
        message: check.path ? '所选 Python 环境中未找到该库。' : `在已检查的 ${attempted.length} 个 Python 环境中未找到。` };
    }
    const message = attempted.length ? `已检查的 ${attempted.length} 个环境中未找到，其余环境未能完成检查。` :
      check.path ? '所选 Python 解释器未能完成检查。' : '常用位置没有可完成检查的 Python 3 解释器。';
    return { ...check, status: 'unchecked', message };
  });
  return { items, options };
}

async function checkConda(check: PersonalCheck, defaults: Candidates): Promise<PersonalCheckResult> {
  const paths = check.path ? [check.path] : defaults.conda ?? [];
  let tried = false;
  for (const path of paths) {
    if (!isAbsolute(path) || !(await stat(path).catch(() => undefined))?.isFile()) continue;
    tried = true;
    try {
      const output = await execute(path, ['--version'], { cwd: parse(path).root, timeout: 3500, killSignal: 'SIGKILL',
        maxBuffer: 16384, windowsHide: true, env: { ...process.env, CONDA_OFFLINE: 'true', CONDA_NO_PLUGINS: 'true' } });
      const match = (output.stdout + '\n' + output.stderr).match(/^conda\s+([0-9][\w.+-]*)\s*$/im);
      if (match) return { ...check, path, status: 'found', version: match[1], message: `已确认 Conda ${match[1]}。` };
    } catch { /* Try the next known executable if this candidate is not usable. */ }
  }
  return { ...check, status: tried ? 'unchecked' : 'missing',
    message: tried ? '无法取得 Conda 版本，请检查可执行文件路径。' :
      check.path ? '所选位置未找到 Conda 程序。' : '常用安装位置未找到 Conda。' };
}

async function checkApplication(check: PersonalCheck, settings: LocalToolsState, defaults: Candidates): Promise<PersonalCheckResult> {
  const key = presetViewer(check);
  if (key) {
    const { status, message, path } = await checkApp(key, check.path, settings, defaults);
    return { ...check, path, status, message };
  }
  const result = await inspectTool({ id: check.id, name: check.name, kind: 'app', path: check.path! });
  return { ...check, status: result.ok ? 'found' : 'missing', message: result.message };
}

export async function inspectPersonalChecks(input: PersonalCheck[], settings: LocalToolsState, defaults = defaultCandidates()): Promise<PersonalCheckReport> {
  const checks = personalCheckSchema.array().parse(input);
  const pythonChecks = checks.filter(check => check.kind === 'python' || check.kind === 'interpreter');
  const other = checks.filter(check => check.kind === 'app' || check.kind === 'conda');
  const [python, nonPython] = await Promise.all([
    pythonChecks.length ? checkPythons(pythonChecks, settings, defaults) : { items: [], options: [] },
    Promise.all(other.map(check => check.kind === 'app' ? checkApplication(check, settings, defaults) : checkConda(check, defaults))),
  ]);
  const results = new Map([...python.items, ...nonPython].map(item => [item.id, item]));
  return { checkedAt: new Date().toISOString(), items: checks.map(check => results.get(check.id)!),
    ...(pythonChecks.length > 0 && { pythonOptions: python.options }) };
}

export async function discoverLocalTools(settings: LocalToolsState, input: LocalToolDiscoveryInput, defaults = defaultCandidates()): Promise<LocalToolDiscovery> {
  const { pythonPath, appPaths } = localToolDiscoveryInputSchema.parse(input);
  const report = await inspectPersonalChecks([
    ...viewers.map(id => ({ id, name: names[id], kind: 'app' as const, path: appPaths?.[id] })),
    ...libraries.map(id => ({ id, name: names[id], kind: 'python' as const, module: id, path: pythonPath })),
  ], settings, defaults);
  const options = pythonPath ? await pythonOptions(settings, defaults, [pythonPath]) : report.pythonOptions;
  return { checkedAt: report.checkedAt, pythonOptions: options,
    items: report.items.map(({ id, kind, ...rest }) => ({ ...rest, key: id as LocalToolDiscoveryItem['key'], kind: kind as 'app'|'python' })) };
}
