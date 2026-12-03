import { ui } from './interface-language';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, ExternalLink, RefreshCw, Terminal } from 'lucide-react';
import type { RuntimeStatus, Task, Workspace } from './types';
import type { AssistantChoice, AssistantChoiceId, AssistantPreference, BuiltinAssistantId } from './assistant-choice';
import './local-assistant-choice.css';
import { ChatTaskAccess } from './ChatTaskAccess';

export const localAssistants = { codex: 'Codex', claude: 'Claude Code', harness: 'DeepSeek Harness' } as const;
export type LocalAssistantId = BuiltinAssistantId;
type Request = <T>(path: string, body?: unknown) => Promise<T>;
const endpoint = 'v1/assistant-preference';
const changedKey = 'chasey.assistant-preference.changed';
type ExternalClient = Exclude<LocalAssistantId, 'codex'>;
type InstallState = 'checking' | 'installed' | 'missing' | 'unknown';
const preference = 'chasey.localAssistant.v1';
function bridge() {
  return (window as Window & { webkit?: { messageHandlers?: { chaseyLocalAssistant?: {
    postMessage: (input: { client: ExternalClient; action: 'check' | 'open' }) => Promise<boolean>;
  } } } }).webkit?.messageHandlers?.chaseyLocalAssistant;
}
export async function openLocalClient(client: ExternalClient) {
  if (!await bridge()?.postMessage({ client, action: 'open' })) throw new Error(ui("请手动打开 ") + localAssistants[client] + '。');
}
function builtin(id: string): id is LocalAssistantId {
  return Object.hasOwn(localAssistants, id);
}
function legacyId() {
  try {
    const saved = localStorage.getItem(preference);
    return saved && builtin(saved) ? saved : undefined;
  } catch { return; }
}
function forgetLegacy() {
  try { localStorage.removeItem(preference); } catch { /* Private browsing may disable storage. */ }
}
export function useLocalAssistant(refreshCodex: () => Promise<void>, request: Request) {
  const [settings, setSettings] = useState<AssistantPreference>();
  const [setupError, setSetupError] = useState('');
  const [saving, setSaving] = useState(false);
  const settingsEpoch = useRef(0), saveLock = useRef(false);
  const read = useCallback(async () => {
    if (saveLock.current) return;
    const token = ++settingsEpoch.current;
    try {
      let result = await request<AssistantPreference>(endpoint);
      if (settingsEpoch.current !== token) return;
      const old = legacyId();
      if (result.selection === null && old) {
        result = await request<AssistantPreference>(endpoint, {selection:{id:old}, ifUnset:true});
      }
      if (settingsEpoch.current !== token) return;
      if (old && result.selection !== null) forgetLegacy();
      setSettings(result); setSetupError('');
    } catch {
      if (settingsEpoch.current === token) {
        setSettings(undefined);
        setSetupError(ui("暂时无法读取这台电脑的助手设置。"));
      }
    }
  }, [request]);

  useEffect(() => {
    void read();
    const focus = () => { void read(); };
    const changed = (event: StorageEvent) => { if (event.key === changedKey) void read(); };
    window.addEventListener('focus', focus);
    window.addEventListener('storage', changed);
    return () => {
      settingsEpoch.current++;
      window.removeEventListener('focus', focus);
      window.removeEventListener('storage', changed);
    };
  }, [read]);

  async function select(selection: AssistantChoice) {
    if (saveLock.current || !settings) return false;
    saveLock.current = true;
    const token = ++settingsEpoch.current;
    setSaving(true); setSetupError('');
    try {
      const result = await request<AssistantPreference>(endpoint, { selection });
      if (settingsEpoch.current !== token) return false;
      setSettings(result); forgetLegacy();
      try { localStorage.setItem(changedKey, crypto.randomUUID()); } catch { /* Refocus also reloads preferences. */ }
      return true;
    } catch {
      if (settingsEpoch.current === token) setSetupError(ui("助手选择未保存，请重试。"));
      return false;
    } finally {
      saveLock.current = false;
      if (settingsEpoch.current === token) setSaving(false);
    }
  }

  const id = settings?.selection?.id ?? 'none';
  const name = builtin(id) ? localAssistants[id] : id === 'custom' ? settings?.selection?.name || ui("其他助手") :
    settings?.selection ? ui("暂不使用助手") : ui("未选择助手");
  const [checked, setChecked] = useState<{ id: AssistantChoiceId; state: InstallState }>({id:'none', state:'unknown'});
  const [checkError, setCheckError] = useState('');
  const seq = useRef(0);
  const check = useCallback(async () => {
    const token = ++seq.current;
    setCheckError('');
    if (!builtin(id)) { setChecked({id, state:'unknown'}); return; }
    setChecked({ id, state: 'checking' });
    let state: InstallState = 'unknown';
    try {
      if (id === 'codex') await refreshCodex();
      else {
        const native = bridge();
        if (native) state = await native.postMessage({ client: id, action: 'check' }) ? 'installed' : 'missing';
      }
    } catch { if (seq.current === token) setCheckError(ui("检查未完成，请重试。")); }
    if (seq.current === token) setChecked({ id, state });
  }, [id, refreshCodex]);
  useEffect(() => { void check(); return () => { seq.current++; }; }, [check]);

  return { id, name, select, check, read, ready: !!settings, configured: !!settings?.selection, saving, setupError,
    state: checked.id === id ? checked.state : builtin(id) ? 'checking' as const : 'unknown' as const,
    error: setupError || checkError, checkError };
}
export type LocalSelection = ReturnType<typeof useLocalAssistant>;

export function LocalAssistantCard({ assistant, runtime }: { assistant: LocalSelection; runtime: RuntimeStatus | null }) {
  const { id, name, state, ready, saving, setupError } = assistant;
  const [editing, setEditing] = useState(false);
  const [customName, setCustomName] = useState('');
  const codex = runtime?.codex;
  let detail: string;
  if (!ready) detail = setupError || ui("正在读取助手设置…");
  else if (setupError || assistant.checkError) detail = setupError || assistant.checkError;
  else if (saving) detail = ui("正在保存助手选择…");
  else if (id === 'none') detail = assistant.configured ? ui("已选择暂不使用助手，需要时可在这里更改。") : ui("可先使用画布、文件夹和版本检查，需要 AI 时再选择助手。");
  else if (id === 'custom') detail = ui("可以复制任务说明或版本报告，到 ") + name + ui(" 的会话中继续。");
  else if (state === 'checking') detail = ui("正在检查本机助手…");
  else if (id === 'codex') detail = codex?.loggedIn ? ui("已检测到 ChatGPT 登录。") : codex?.error || ui("尚未确认 Codex 登录状态。");
  else if (state === 'installed') detail = ui("已找到本机客户端。登录和模型选择在客户端内完成。");
  else if (state === 'missing') detail = ui("未检测到 ") + name + ui("。安装后可重新检查，也可以将任务说明复制到已有会话。");
  else detail = ui("可以复制任务说明到已有会话。打开追追桌面窗口可检查本机安装。");
  function editName() {
    setEditing(true);
    setCustomName(id === 'custom' ? name : '');
  }
  async function change(value: string) {
    if (value === 'custom') { editName(); return; }
    setEditing(false);
    if (value === 'none' || builtin(value)) await assistant.select({id:value});
  }
  return <section className="connection-card local-assistant-card" aria-labelledby="local-assistant-heading">
    <header className="assistant-card-heading"><div className="connection-icon"><Terminal size={23} /></div>
      <div><h2 id="local-assistant-heading">{ui("本机助手")}</h2>
        <p>{ui("在这台电脑上，选择你想用来协作的助手。选择保存在本机。")}</p></div>
    </header>
    <div className="assistant-choice">
      <label>{ui("默认助手")}<select value={editing ? 'custom' : assistant.configured ? id : ''} disabled={!ready || saving}
        onChange={e => void change(e.target.value)}>
        <option value="" disabled>{ui("请选择助手")}</option>
        {Object.entries(localAssistants).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        <option value="custom">{id === 'custom' ? name + ui("（自定义）") : ui("其他助手…")}</option>
        <option value="none">{ui("暂不使用助手")}</option>
      </select></label>
      {ready && builtin(id) && !editing && <button type="button" className="button secondary" disabled={saving || state === 'checking'} onClick={() => void assistant.check()}><RefreshCw size={14} />{ui("检查本机助手")}</button>}
      {ready && id === 'custom' && !editing && <button type="button" className="text-button" onClick={editName}>{ui("修改助手名称")}</button>}
      {!ready && setupError && <button type="button" className="button secondary" onClick={() => void assistant.read()}>{ui("重新读取设置")}</button>}
    </div>
    {editing && <form className="personal-assistant-name" onSubmit={async e => {
      e.preventDefault();
      if (customName.trim() && await assistant.select({id:'custom', name:customName.trim()})) setEditing(false);
    }}><label>{ui("助手名称")}<input autoFocus required maxLength={80} value={customName} disabled={saving}
      placeholder={ui("输入你使用的助手名称")} onChange={e => setCustomName(e.target.value)} /></label>
      <button type="submit" className="button primary" disabled={saving || !customName.trim()}>{ui("保存助手")}</button>
      <button type="button" className="text-button" disabled={saving} onClick={() => setEditing(false)}>{ui("取消")}</button>
    </form>}
    <p className="assistant-client-status" role={setupError || assistant.checkError ? 'alert' : 'status'}>{detail} {id === 'codex' && codex?.version && <small>{codex.version}</small>}</p>
    {ready && builtin(id) && <>
      <div className="assistant-task-help"><h3>{ui("从追追发起任务")}</h3>
        <p>{id === 'codex'
          ? ui("打开一张任务卡片，点「协助拆解」让 Codex 建议下一步，或点「本地执行」让它在这台电脑上处理任务。结果保存在「执行记录」。")
          : ui("打开一张任务卡片，点「复制任务说明」，在 ") + name + ui(" 聊天里粘贴并发送。检测到客户端后，也可以点「复制并打开」。")}</p>
        <p className="assistant-setup-hint">{ui("从任务卡片开始，跳过下方配置即可。")}</p>
      </div>
      <ChatTaskAccess key={id} id={id} name={name}/>
    </>}
  </section>;
}

export function taskHandoff(task: Task, workspace: Workspace, mcpAvailable: boolean) {
  const header = ['请协助处理追追任务「' + task.title + '」。', '项目：' + workspace.name, '任务编号：' + task.id];
  const parent = workspace.tasks.find(t => t.id === task.parentId);
  const before = workspace.dependencies.filter(d => d.target === task.id).map(d => workspace.tasks.find(t => t.id === d.source)?.title);
  return [...header, parent && '上级任务：' + parent.title, task.description && '目标：' + task.description,
    before.length > 0 && '前置任务：' + before.filter(Boolean).join('、'), task.notes && '研究笔记：' + task.notes,
    mcpAvailable && '如已接入 chasey-tasks，请用 get_task 读取这项任务，用 propose_subtasks 提交拆解建议，或用 save_draft 保存草稿。'].filter(Boolean).join('\n');
}

export function TaskHandoff({ assistant, task, workspace, mcpAvailable, dirty, onConfigure }: {
  assistant: LocalSelection; task: Task; workspace: Workspace; mcpAvailable: boolean; dirty: boolean; onConfigure?: () => void;
}) {
  const [status, setStatus] = useState(''), [manual, setManual] = useState(false), [opening, setOpening] = useState(false);
  const name = assistant.name;
  const prompt = taskHandoff(task, workspace, mcpAvailable && assistant.id !== 'custom');
  async function transfer(open: boolean) {
    setStatus(''); setManual(false); setOpening(true);
    try {
      await navigator.clipboard.writeText(prompt);
    } catch {
      setManual(true); setStatus(ui("请选中下方的任务说明，复制到 ") + name + ui(" 会话。"));
      setOpening(false); return;
    }
    try {
      if (open && (assistant.id === 'claude' || assistant.id === 'harness')) {
        await openLocalClient(assistant.id);
      }
      setStatus(ui("任务说明已复制，请在 ") + name + ui(" 会话中粘贴并发送。"));
    } catch {
      setStatus(ui("任务说明已复制。请手动打开 ") + name + ui(" 并粘贴。"));
    } finally { setOpening(false); }
  }
  if (assistant.id === 'none') return <section className="inspector-section codex-section"><h3>{ui("AI 协作")}</h3>
    <p className="muted small">{assistant.ready ? ui("需要助手协作时，可在「本机连接」选择自己的助手。") : assistant.setupError || ui("正在读取助手设置…")}</p>
    {onConfigure && <button type="button" className="button secondary" onClick={onConfigure}>{ui("选择本机助手")}</button>}
  </section>;
  return <section className="inspector-section codex-section"><h3>{ui("与")} {name} {ui("协作")}</h3>
    <p className="muted small">{dirty ? ui("请先保存任务修改。") : ui("复制任务说明，在 ") + name + ui(" 聊天里粘贴并发送。") + (mcpAvailable && assistant.id !== 'custom' ? ui("想从聊天里把草稿存回这张卡片，可在「本机连接 → 本机助手」设置聊天访问。") : '')}</p>
    <div className="ssh-actions">
      {assistant.state === 'installed' && <button className="button lavender" disabled={dirty || opening} onClick={() => void transfer(true)}><ExternalLink size={14}/>{ui("复制并打开")} {name}</button>}
      <button className="button secondary" disabled={dirty || opening} onClick={() => void transfer(false)}><Copy size={14}/>{ui("复制任务说明")}</button>
    </div>
    {status && <p role="status" className="micro">{status}</p>}
    {manual && <textarea readOnly aria-label={ui("任务说明")} value={prompt} onFocus={e => e.target.select()} />}
  </section>;
}
