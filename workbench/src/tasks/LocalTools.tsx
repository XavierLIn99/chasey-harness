import { ui } from './interface-language';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Copy, FolderOpen, Plus, RefreshCw } from 'lucide-react';
import { localToolSchema, type LocalTool, type LocalToolCheck, type LocalToolsState } from './local-tools';
import { LocalToolDiscoveryPanel, isDiscoveredToolSaved, toolPicker } from './LocalToolDiscoveryPanel';
import type { PersonalCheckResult } from './personal-checks';
import { ProjectEnvironmentSetup } from './ProjectEnvironmentSetup';
import { ProjectAppSetup } from './ProjectAppSetup';
import { ToolInstallAssistant } from './ToolInstallAssistant';
import type { AssistantChoiceId } from './assistant-choice';
import './local-tools.css';

type Request = <T>(path: string, body?: unknown) => Promise<T>;
type Draft = { id?: string; name: string; kind: LocalTool['kind']; path: string; module: string };

const templates: Record<string, Pick<Draft, 'name' | 'kind' | 'module'>> = {
  ovito: { name: 'OVITO', kind: 'app', module: '' },
  vesta: { name: 'VESTA', kind: 'app', module: '' },
  ase: { name: 'ASE', kind: 'python', module: 'ase' },
  pymatgen: { name: 'pymatgen', kind: 'python', module: 'pymatgen' },
  app: { name: '', kind: 'app', module: '' },
  python: { name: '', kind: 'python', module: '' },
};

const handoff = [
  '请协助我配置这台电脑上追追的「本机工具」。通过已连接的 chasey-tasks 调用 list_local_tools，了解我已经登记的工具。',
  '先问我要使用哪些软件或 Python 库。请根据我的选择核实本机应用或 Python 解释器的实际路径，再用 register_local_tool 登记。Python 库还需要填写可导入的模块名。',
  '最后列出你登记的工具和路径，我会回到追追点「刷新列表」和「检查」。',
].join('\n');

function newToolId(name: string) {
  const stem = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
  const base = /^[a-z]/.test(stem) ? stem : 'tool';
  return base + '-' + crypto.randomUUID();
}

export function LocalTools({ request, assistant = 'none', assistantName, onConfigureAssistant }: {
  request: Request; assistant?: AssistantChoiceId; assistantName?: string; onConfigureAssistant?: () => void;
}) {
  const [state, setState] = useState<LocalToolsState | null>(null);
  const [pending, setPending] = useState('');
  const locked = useRef(false);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [editing, setEditing] = useState(false);
  const [template, setTemplate] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState('');
  const [checkRevision, setCheckRevision] = useState(0);
  const onBound = () => setCheckRevision(n => n + 1);
  const [checks, setChecks] = useState<Record<string, LocalToolCheck>>({});
  const [manualCopy, setManualCopy] = useState(false);

  useEffect(() => {
    let active = true;
    locked.current = true; setPending('read'); setError(''); setMessage('');
    request<LocalToolsState>('v1/local-tools/settings')
      .then(next => { if (active) { setState(next); setChecks({}); } })
      .catch((e: Error) => { if (active) setError(e.message); })
      .finally(() => { if (active) { locked.current = false; setPending(''); } });
    return () => { active = false; };
  }, [request, refresh]);

  async function action(key: string, run: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true; setPending(key); setMessage(''); setError('');
    try { await run(); }
    catch (e) { setError(e instanceof Error ? e.message : ui("操作未完成，请重试。")); }
    finally { locked.current = false; setPending(''); }
  }

  function finishForm() {
    setEditing(false); setDraft(null); setTemplate(''); setRemoving(''); setManualCopy(false);
  }

  async function update(body: unknown, notice: string) {
    const next = await request<LocalToolsState>('v1/local-tools', body);
    setState(next); setMessage(notice); setChecks({}); finishForm();
  }

  function startForm(tool?: LocalTool) {
    finishForm(); setError(''); setMessage(''); setEditing(true);
    if (tool) setDraft({ ...tool, module: tool.module ?? '' });
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (!draft || !state?.enabled) return;
    const parsed = localToolSchema.safeParse({ id: draft.id ?? newToolId(draft.name), kind: draft.kind,
      name: draft.name.trim(), path: draft.path.trim(), ...(draft.kind === 'python' && { module: draft.module.trim() }) });
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    void action('save', () => update({ action: 'upsert', tool: parsed.data }, '已保存「' + parsed.data.name + '」。'));
  }

  async function choosePath() {
    const picker = toolPicker();
    if (!draft || !picker) return;
    const path = await picker.postMessage({ action: 'choose-tool', kind: draft.kind });
    if (typeof path === 'string' && path) setDraft({ ...draft, path });
  }

  async function copyHandoff() {
    try {
      await navigator.clipboard.writeText(handoff); setManualCopy(false);
      setMessage(ui("已复制，可粘贴到已连接追追的助手会话。"));
    } catch { setManualCopy(true); }
  }

  function share(item: PersonalCheckResult) {
    if (!item.path || item.status !== 'found') return;
    const path = item.path;
    void action('save-detected', async () => {
      const current = await request<LocalToolsState>('v1/local-tools/settings');
      setState(current);
      if (!current.enabled) throw Error(ui("请在「与助手共享」中开启共享，再保存工具。"));
      if (isDiscoveredToolSaved(current.tools, item)) { setMessage(item.name + ui(" 的这个路径已共享。")); return; }
      const id = current.tools.some(tool => tool.id === item.id) ? newToolId(item.name) : item.id;
      const tool: LocalTool = { id, name: item.name, kind: item.kind === 'python' ? 'python' : 'app', path, ...(item.module && { module: item.module }) };
      await update({ action: 'upsert', tool }, '已将 ' + item.name + ' 的这个路径保存给助手。');
    });
  }

  return <section id="local-tools-section" tabIndex={-1} className="connection-card local-tools-card" aria-labelledby="local-tools-heading">
    <LocalToolDiscoveryPanel key={checkRevision} request={request} state={state} busy={!!pending && pending !== 'read'} save={share} />
    <ToolInstallAssistant request={request} assistant={assistant} assistantName={assistantName} onConfigureAssistant={onConfigureAssistant} />
    <section className="project-folder-tools" aria-labelledby="project-setup-heading">
      <h3 id="project-setup-heading">{ui("配置到文件夹")}</h3>
      <ProjectEnvironmentSetup request={request} onBound={onBound} />
      <ProjectAppSetup request={request} onBound={onBound} />
    </section>
    <details className="local-tools-sharing">
      <summary>{ui("与助手共享")} <span>{state ? (state.enabled ? ui("已开启") : ui("已关闭")) : ''}</span></summary>
      <div className="local-tools-sharing-body">
        <div className="local-tools-sharing-setting">
          <p>{ui("开启后，助手可读取和编辑下方的共享登记。在个人清单完成检查后，可点「保存供助手使用」来共享该工具的路径。")}</p>
          {state && <button type="button" role="switch" aria-label={ui("与助手共享本机工具")} aria-checked={state.enabled}
            className="local-tools-switch" disabled={!!pending}
            onClick={() => void action('toggle', () => update({ action: 'setEnabled', enabled: !state.enabled },
              state.enabled ? '已关闭共享，配置仍保存在本机。' : '已开启，可在检查结果中选择要共享的工具。'))}>
            <span className="local-tools-track" aria-hidden="true" />{state.enabled ? ui("已开启") : ui("已关闭")}
          </button>}
        </div>
        {!state && !error && <p role="status">{ui("正在读取共享设置…")}</p>}
        {state?.enabled && <div className="local-tools-toolbar">
          <button type="button" className="button secondary" disabled={!!pending || editing} onClick={() => startForm()}><Plus size={15} />{ui("添加工具")}</button>
          <button type="button" className="button secondary" disabled={!!pending} onClick={() => void action('copy', copyHandoff)}><Copy size={14} />{ui("复制配置说明")}</button>
          <button type="button" className="text-button" disabled={!!pending || editing} onClick={() => { setRemoving(''); setRefresh(i => i + 1); }}><RefreshCw size={14} />{ui("刷新列表")}</button>
        </div>}
        {manualCopy && state?.enabled && <label className="local-tools-field">{ui("选择并复制给助手")}<textarea readOnly value={handoff} onFocus={e => e.target.select()} /></label>}
        {state?.enabled && editing && <form className="local-tool-form" onSubmit={save}>
          <fieldset disabled={!!pending}>
            <legend>{draft?.id ? ui("编辑工具") : ui("添加本机工具")}</legend>
            {!draft?.id && <label className="local-tools-field">{ui("选择工具")}<select value={template} onChange={e => {
              const key = e.target.value; setTemplate(key); setDraft(key ? { ...templates[key], path: '' } : null);
            }}>
              <option value="">{ui("请选择")}</option>
              <optgroup label={ui("可视化软件")}><option value="ovito">OVITO</option><option value="vesta">VESTA</option><option value="app">{ui("其他应用")}</option></optgroup>
              <optgroup label={ui("Python 库")}><option value="ase">ASE</option><option value="pymatgen">pymatgen</option><option value="python">{ui("其他 Python 库")}</option></optgroup>
            </select></label>}
            {draft && <>
              <div className="local-tools-fields"><label className="local-tools-field">{ui("显示名称")}<input required maxLength={120} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })}/></label>
                {draft.kind === 'python' && <label className="local-tools-field">{ui("Python 模块名")}<input required maxLength={128} placeholder={ui("例如 ase")} value={draft.module} onChange={e => setDraft({ ...draft, module: e.target.value })}/></label>}</div>
              <div className="local-tools-path-field"><label className="local-tools-field">{draft.kind === 'app' ? ui("应用路径") : ui("Python 解释器路径")}
                <input required value={draft.path} placeholder={draft.kind === 'app' ? ui("应用或可执行文件的完整路径") : ui("已安装该库的 Python 可执行文件的完整路径")}
                  onChange={e => setDraft({ ...draft, path: e.target.value })}/></label>
                {toolPicker() && <button type="button" className="button secondary" onClick={() => void action('choose', choosePath)}><FolderOpen size={14} />{ui("选择文件")}</button>}
              </div>
            </>}
            <div className="local-tools-actions"><button type="button" className="text-button" onClick={finishForm}>{ui("取消")}</button>
              <button className="button primary" disabled={!draft}>{ui("保存工具")}</button></div>
          </fieldset></form>}
        {state && state.tools.length > 0 && <ul className="local-tools-list" aria-label={ui("已登记的工具")}>
          {state.tools.map(tool => <li key={tool.id}>
            <div className="local-tool-row"><div><strong>{tool.name}</strong><span className="local-tools-kind">{tool.kind === 'app' ? ui("应用") : 'Python · ' + tool.module}</span>
              <code>{tool.path}</code></div>
              {state.enabled && <div className="local-tools-actions"><button type="button" className="text-button" disabled={!!pending || editing}
                onClick={() => void action('check:' + tool.id, async () => {
                  const result = await request<LocalToolCheck>('v1/local-tools/check', { id: tool.id });
                  setChecks(old => ({ ...old, [tool.id]: result }));
                })}>{pending === 'check:' + tool.id ? ui("检查中…") : ui("检查")}</button>
                <button type="button" className="text-button" disabled={!!pending || editing} onClick={() => startForm(tool)}>{ui("编辑")}</button>
                <button type="button" className="text-button" disabled={!!pending || editing} onClick={() => setRemoving(tool.id)}>{ui("移除")}</button></div>}
            </div>
            {state.enabled && checks[tool.id] && <p role="status" className={checks[tool.id].ok ? 'local-tool-pass' : 'local-tool-fail'}>{checks[tool.id].message}</p>}
            {state.enabled && removing === tool.id && <div className="local-tools-confirm"><span>{ui("移除「")}{tool.name}{ui("」的登记？")}</span>
              <button type="button" className="text-button" disabled={!!pending} onClick={() => setRemoving('')}>{ui("取消")}</button>
              <button type="button" className="button secondary" disabled={!!pending} onClick={() => void action('remove', () => update({ action: 'remove', id: tool.id }, '已移除工具登记。'))}>{ui("确认移除")}</button></div>}
          </li>)}</ul>}
      </div>
    </details>
    {error && <p className="local-tool-fail" role="alert">{error} {!state && <button type="button" className="text-button" disabled={!!pending} onClick={() => setRefresh(i => i + 1)}>{ui("重试")}</button>}</p>}
    {message && <p role="status">{message}</p>}
  </section>;
}
