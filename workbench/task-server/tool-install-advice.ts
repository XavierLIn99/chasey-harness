import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, rm, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import type { InstallAssistant, ToolInstallAdvice, ToolInstallReport } from '../src/tasks/tool-install.js';
import { codexText } from './codex-text.js';

const exec = promisify(execFile);
const labels = { vesta: 'VESTA', ovito: 'OVITO', conda: 'Conda', python: 'Python', pypi: 'Python 库', other: '自定义本机工具' };
const status = { found: '已找到', missing: '未找到', unchecked: '未能确认' };
const actions = {
  keep: '继续使用现有工具，需要时再检查版本。',
  download: '点安装助手中的下载按钮，将已核实的安装包保存到选定文件夹。',
  official: '打开检查结果中的官方页面，按系统和处理器型号选择安装包。',
  project: '前往「配置到文件夹」，选择或创建项目环境，再安装所需的 Python 库。',
  recheck: '核对个人检查项中选择的工具或环境，再运行版本检查。',
} as const;
type Action = keyof typeof actions;
const response = z.object({ explanation: z.string().trim().min(1).max(950), action: z.enum(['keep', 'download', 'official', 'project', 'recheck']) }).strict();
const answerShape = {
  type: 'object', additionalProperties: false, required: ['explanation', 'action'],
  properties: { explanation: { type: 'string' }, action: { type: 'string', enum: Object.keys(actions) } },
};

function version(value?: string) {
  return value && /^v?\d[0-9a-zA-Z._+!-]{0,70}$/.test(value) ? value : '未知';
}

// Send only public software identifiers and version facts. Custom labels, paths and probe diagnostics stay local.
function prepare(report: ToolInstallReport) {
  const distribution = report.distribution && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(report.distribution) ? report.distribution : undefined;
  const available: Action[] = ['recheck'];
  if (report.installed.status === 'found') available.push('keep');
  if (report.release.page) available.push('official');
  if (report.release.artifact) available.push('download');
  if (report.tool === 'pypi' && distribution) available.push('project');

  const evidence = {
    工具: report.tool === 'pypi' && distribution ? distribution : labels[report.tool],
    本机系统: ['darwin', 'win32', 'linux', 'macOS', 'Windows', 'Linux'].includes(report.platform) ? report.platform : '其他系统',
    处理器架构: ['arm64', 'x64', 'ia32', 'arm', 'aarch64', 'x86_64'].includes(report.arch) ? report.arch : '未确认',
    本机检查: status[report.installed.status],
    本机版本: report.installed.status === 'found' ? version(report.installed.version) : '未知',
    官方版本: version(report.release.version),
    ...(report.tool === 'vesta' && { 发布渠道: report.channel === 'development' ? '开发版' : '稳定版' }),
    ...(report.tool === 'conda' && { 比较说明: '官方安装包属于 Miniforge 发行版，其发行版本号不能直接和 conda 命令版本号比较。' }),
    ...(report.tool === 'ovito' && { 比较说明: '如版本证据没有注明 Basic 或 Pro，不要推断当前版本的授权或能否跨版本升级。' }),
    有官方页面: !!report.release.page,
    当前系统安装包: report.release.artifact ? '已核实，可在追追中下载。' : '此次没有已核实的本机安装包。请勿建议通过追追直接下载。',
    可用操作: Object.fromEntries(available.map(action => [action, actions[action]])),
  };
  const instructions = [
    '根据这些来自追追的版本检查事实，用简短中文帮助用户决定保留、检查或下载软件。',
    '只解释已知事实和追追提供的操作。对于未知版本、不同版本系列、软件兼容性、授权和预发布状态，请保留不确定性。',
    '用户自己点击按钮下载或安装。请勿调用工具、访问设备或网络、运行命令、编造链接或声称安装已完成。',
  ].join('\n');
  return { available, prompt: instructions + '\n' + JSON.stringify(evidence) };
}

async function locateClaude() {
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const dirs = [join(homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', ...(process.env.PATH ?? '').split(delimiter)];
  for (const dir of new Set(dirs.filter(isAbsolute))) {
    const file = join(dir, name);
    try { if (!(await stat(file)).isFile()) continue; await access(file, constants.X_OK); return file; }
    catch { /* Try the next installed CLI. */ }
  }
}

async function claudeText(executable: string, prompt: string, signal: AbortSignal) {
  const cwd = await mkdtemp(join(tmpdir(), 'chasey-tool-advice-'));
  try {
    const child = exec(executable, ['--print', '--output-format', 'text', '--tools', '', '--disable-slash-commands',
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-chrome', '--no-session-persistence',
      '--setting-sources', 'project', '--settings', '{"disableAllHooks":true}', '--permission-mode', 'dontAsk',
      '--system-prompt', '你是只提供软件版本与安装建议的助手。此次只能依据用户消息中的版本事实生成 JSON。'],
      { cwd, signal, timeout: 120000, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 512 * 1024 });
    child.child.stdin?.on('error', () => {});
    child.child.stdin?.end(prompt);
    return (await child).stdout.trim();
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

function renderAnswer(raw: string, available: Action[]) {
  const source = raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
  const answer = response.parse(JSON.parse(source));
  if (!available.includes(answer.action) ||
    (!available.includes('download') && /(?:点[击选]?|按下).{0,10}下载按钮|追追(?:可|可以|会|将|能)(?:帮你|协助)?(?:直接)?下载/u.test(answer.explanation)) ||
    /(?:[a-z][\w+.-]*:\/\/|\bwww\.|\]\s*\(|```|<\/?\w|\b(?:sudo|curl|wget|brew|pip3?|conda)\s+(?:install|update|upgrade|create|https?:|-[a-z]))/i.test(answer.explanation))
    throw Error('无效的安装建议。');
  const instruction = actions[answer.action];
  return answer.explanation.includes(instruction) ? answer.explanation : answer.explanation + '\n\n' + instruction;
}

export async function getToolInstallAdvice(assistant: InstallAssistant, report: ToolInstallReport, codexExecutable: string | undefined, signal: AbortSignal,
  options: { findClaude?: typeof locateClaude } = {}): Promise<ToolInstallAdvice> {
  const { prompt, available } = prepare(report);
  signal.throwIfAborted();
  const claude = assistant === 'claude' ? await (options.findClaude ?? locateClaude)() : undefined;
  if (assistant === 'custom' || assistant === 'harness' || (assistant === 'claude' && !claude)) {
    return { mode: 'handoff', text: prompt + '\n请用中文回复你的建议和下一步操作。' };
  }
  if (assistant !== 'codex' && assistant !== 'claude') throw Error('请先在本机连接中选择助手。');
  if (assistant === 'codex' && !codexExecutable) throw Error('请先在「本机连接」检查 Codex 是否已安装并登录。');
  const name = assistant === 'codex' ? 'Codex' : 'Claude Code';
  const request = prompt + '\n只输出 JSON 对象。explanation 只用一到两句中文解释判断依据。下一步由界面显示，在 action 中选择一个可用操作键即可。请勿输出地址、命令和 Markdown 链接。';
  let raw: string;
  try {
    raw = assistant === 'codex' ? await codexText(codexExecutable!, request, signal, answerShape) : await claudeText(claude!, request, signal);
  } catch (err) {
    if (signal.aborted) throw Error('本次 AI 建议已中止。');
    const text = String((err as { stderr?: string }).stderr ?? '');
    if (/limit|quota|rate.?limit|insufficient|usage exceeded|429/i.test(text)) throw Error(name + ' 的额度或请求频率已达上限，请稍后重试。');
    if (/not logged|unauthori[sz]ed|sign.?in|authenticate|401/i.test(text)) throw Error('请在本机登录 ' + name + '，再生成安装建议。');
    throw Error(name + ' 未返回建议。请检查本机登录、网络及可用额度后重试。');
  }
  try { return { mode: 'generated', text: renderAnswer(raw, available) }; }
  catch { throw Error(name + ' 返回的建议无法用本次检查结果核实，请重新生成。'); }
}
