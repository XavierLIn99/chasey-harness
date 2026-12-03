import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, parse } from 'node:path';
import { promisify } from 'node:util';
import {
  localToolIdSchema, localToolSchema, localToolsStateSchema,
  type LocalTool, type LocalToolCheck, type LocalToolsState,
} from '../src/tasks/local-tools.js';

const execute = promisify(execFile);
const pythonProbe = [
  'import importlib.util, json, platform, sys',
  'modules = {}',
  'for name in sys.argv[1:]:',
  '  found = importlib.util.find_spec(name) is not None',
  '  version = None',
  '  if found:',
  '    try:',
  '        from importlib import metadata',
  '        version = metadata.version(name)',
  '    except (ImportError, LookupError):',
  '        pass',
  '  modules[name] = {"found": found, "version": version}',
  'print(json.dumps({"modules": modules, "python": platform.python_version()}))',
].join('\n');

type PythonReport = { python: string; modules: Record<string, {found: boolean; version: string | null}> };
export async function probeLocalPython(path: string, modules: string[], timeout = 6000): Promise<PythonReport | undefined> {
  if (!isAbsolute(path)) return;
  try {
    // Start outside the project and ignore PYTHONPATH. The chosen interpreter's own site directories still apply.
    const { stdout } = await execute(path, ['-E', '-B', '-c', pythonProbe, ...modules], {
      cwd: parse(path).root, timeout, killSignal: 'SIGKILL', maxBuffer: 16384, windowsHide: true,
    });
    const report = JSON.parse(stdout.trim());
    if (typeof report.python === 'string' && report.python.startsWith('3.') && modules.every(name =>
      typeof report.modules?.[name]?.found === 'boolean' &&
      (report.modules[name].version === null || typeof report.modules[name].version === 'string'))) return report;
  } catch { /* Missing binaries, timeouts and invalid output cannot establish package availability. */ }
}

export async function inspectTool(tool: LocalTool): Promise<LocalToolCheck> {
  const target = await stat(tool.path).catch(() => undefined);
  if (!target) return { ok: false, message: '找不到该路径，或当前用户无法访问。' };

  if (tool.kind === 'app' && basename(tool.path).toLowerCase().endsWith('.app')) {
    const plist = target.isDirectory() && await stat(join(tool.path, 'Contents/Info.plist')).catch(() => undefined);
    return plist && plist.isFile()
      ? { ok: true, message: '已找到 macOS 应用包。' }
      : { ok: false, message: '此路径缺少有效的 macOS 应用包结构。' };
  }
  if (!target.isFile()) return { ok: false, message: '请选择可执行文件的完整路径。' };
  try { await access(tool.path, constants.X_OK); }
  catch { return { ok: false, message: '当前用户没有该文件的执行权限。' }; }
  if (tool.kind === 'app') return { ok: true, message: '已找到可执行文件。' };

  const report = await probeLocalPython(tool.path, [tool.module!]);
  if (!report) return { ok: false, message: 'Python 检查未完成，请确认路径指向所选环境的 Python 3 解释器。' };
  const entry = report.modules[tool.module!];
  return entry.found
    ? { ok: true, message: `Python ${report.python} 已找到 ${tool.module}${entry.version ? ' ' + entry.version : ''}。` }
    : { ok: false, message: `Python ${report.python} 在该环境中未找到 ${tool.module}。` };
}

export function localToolsStore(dataDir: string) {
  const filename = join(dataDir, 'local-tools.json');
  let pending: Promise<void> = Promise.resolve();
  async function read(): Promise<LocalToolsState> {
    try { return localToolsStateSchema.parse(JSON.parse(await readFile(filename, 'utf8'))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { enabled: false, tools: [] };
      throw Error('本机工具配置无法读取，请检查配置文件。');
    }
  }
  function change(update: (state: LocalToolsState) => LocalToolsState) {
    const result = pending.then(async () => {
      const state = update(await read());
      await mkdir(dataDir, { recursive: true, mode: 0o700 });
      const temp = filename + '.' + randomUUID() + '.tmp';
      try {
        await writeFile(temp, JSON.stringify(state, null, 2), { flag: 'wx', mode: 0o600 });
        await rename(temp, filename);
      } finally { await rm(temp, { force: true }); }
      return state;
    });
    pending = result.then(() => {}, () => {});
    return result;
  }
  function requireEnabled(state: LocalToolsState) {
    if (!state.enabled) throw Error('请先在追追「本机连接」中启用本机工具。');
  }
  async function settings() { await pending; return read(); }
  return {
    settings,
    async agentView(): Promise<LocalToolsState> {
      const state = await settings();
      return state.enabled ? state : { enabled: false, tools: [] };
    },
    setEnabled(enabled: boolean) {
      return change(state => {
        if (typeof enabled !== 'boolean') throw Error('请选择是否启用本机工具。');
        return { ...state, enabled };
      });
    },
    upsert(input: unknown) {
      return change(state => {
        requireEnabled(state);
        const parsed = localToolSchema.safeParse(input);
        if (!parsed.success) throw Error(parsed.error.issues[0].message);
        const tool = parsed.data;
        const index = state.tools.findIndex(item => item.id === tool.id);
        if (index === -1) state.tools.push(tool);
        else state.tools[index] = tool;
        return state;
      });
    },
    remove(id: string) {
      return change(state => {
        requireEnabled(state);
        if (!localToolIdSchema.safeParse(id).success) throw Error('工具标识无效。');
        return { ...state, tools: state.tools.filter(tool => tool.id !== id) };
      });
    },
    async check(id: string) {
      const state = await settings();
      requireEnabled(state);
      const tool = state.tools.find(item => item.id === id);
      if (!tool) throw Error('找不到这个本机工具，请先保存配置。');
      return inspectTool(tool);
    },
  };
}
