import { ui } from './interface-language';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Box, CheckCircle2, FolderOpen, Plus, Search } from 'lucide-react';
import type { LocalTool, LocalToolsState } from './local-tools';
import { personalCheckSchema, presetViewer, type PersonalCheck, type PersonalCheckReport, type PersonalCheckResult } from './personal-checks';

type Request = <T>(path: string, body?: unknown) => Promise<T>;
type Checklist = { items: PersonalCheck[] };
type Environment = { label: string; path: string };

const presets: PersonalCheck[] = [
  { id: 'conda', name: 'Conda', kind: 'conda' },
  { id: 'python', name: 'Python', kind: 'interpreter' },
  { id: 'ovito', name: 'OVITO', kind: 'app' }, { id: 'vesta', name: 'VESTA', kind: 'app' },
  { id: 'ase', name: 'ASE', kind: 'python', module: 'ase' },
  { id: 'pymatgen', name: 'pymatgen', kind: 'python', module: 'pymatgen' },
];
const kinds = { conda: '环境管理器', interpreter: 'Python 解释器', app: '应用', python: 'Python 库' };
const status = { found: '已找到', missing: '未找到', unchecked: '未能检查' };
const endpoint = 'v1/personal-checks';

export function toolPicker() {
  type Bridge = { postMessage(input: { action: 'choose-tool'; kind: LocalTool['kind'] }): Promise<string | null> };
  return (window as Window & { webkit?: { messageHandlers?: { chaseyLocalAssistant?: Bridge } } }).webkit?.messageHandlers?.chaseyLocalAssistant;
}

export function isDiscoveredToolSaved(tools: LocalTool[], item: PersonalCheckResult) {
  const kind = item.kind === 'python' ? 'python' : 'app';
  return tools.some(tool => tool.kind === kind && tool.path === item.path &&
    (kind === 'app' || tool.module === item.module));
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : '操作未完成，请重试。';
}

function CheckEditor({ original, items, busy, request, submit, cancel }: {
  original?: PersonalCheck; items: PersonalCheck[]; busy: boolean; request: Request;
  submit: (item: PersonalCheck) => void; cancel: () => void;
}) {
  const [choice, setChoice] = useState('');
  const [draft, setDraft] = useState<PersonalCheck | undefined>(original);
  const [mode, setMode] = useState<'auto' | 'manual' | 'environment'>(original?.path ? 'manual' : 'auto');
  const [envs, setEnvs] = useState<Environment[] | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const python = draft?.kind === 'python' || draft?.kind === 'interpreter';
  const pathRequired = !!draft && draft.kind === 'app' && !presetViewer(draft);

  function start(value: string) {
    setChoice(value); setError('');
    const preset = presets.find(item => item.id === value);
    const id = preset?.id ?? 'tool';
    const nextId = id + '-' + crypto.randomUUID().slice(0, 8);
    setDraft(value ? preset ? { ...preset, id: nextId } : {
      id: nextId, name: '', kind: value === 'custom-module' ? 'python' : 'app',
    } : undefined);
    setMode(value === 'custom-app' ? 'manual' : 'auto');
  }

  async function environments() {
    setReading(true); setError('');
    try { setEnvs((await request<{ options: Environment[] }>(endpoint + '/environments')).options); }
    catch (e) { setEnvs(null); setError(errorMessage(e)); }
    finally { setReading(false); }
  }

  async function pickPath() {
    const picker = toolPicker();
    if (!draft || !picker) return;
    setReading(true); setError('');
    try {
      const path = await picker.postMessage({ action: 'choose-tool', kind: python ? 'python' : 'app' });
      if (path) setDraft({ ...draft, path });
    } catch (e) { setError(errorMessage(e)); }
    finally { setReading(false); }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    const parsed = personalCheckSchema.safeParse({
      ...draft, name: draft.name.trim(), path: mode === 'auto' ? undefined : draft.path?.trim(),
    });
    if (!parsed.success) { setError(parsed.error.issues[0].message); return; }
    const next = parsed.data;
    const duplicate = items.some(item => item.id !== next.id && item.kind === next.kind && item.path === next.path &&
      (item.kind === 'python' ? item.module === next.module : item.kind !== 'app' || !!item.path || presetViewer(item) === presetViewer(next)));
    if (duplicate) { setError(ui("清单中已有相同工具和位置。可以编辑已有条目，或选择另一个位置。")); return; }
    submit(next);
  }

  return <form className="local-tool-form personal-check-form" onSubmit={save}>
    <fieldset disabled={busy || reading}>
      <legend>{original ? ui("编辑检查项") : ui("添加检查项")}</legend>
      {!original && <label className="local-tools-field">{ui("检查对象")}<select value={choice} onChange={e => start(e.target.value)}>
        <option value="">{ui("请选择")}</option>
        <optgroup label={ui("常用工具")}>{presets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>
        <optgroup label={ui("自定义")}><option value="custom-app">{ui("其他应用")}</option><option value="custom-module">{ui("其他 Python 库")}</option></optgroup>
      </select></label>}
      {draft && <>
        <div className="local-tools-fields">
          <label className="local-tools-field">{ui("检查项名称")}<input required maxLength={120} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })}/></label>
          {draft.kind === 'python' && <label className="local-tools-field">{ui("导入模块名")}<input required maxLength={128} placeholder={ui("例如 numpy")} value={draft.module ?? ''} onChange={e => setDraft({ ...draft, module: e.target.value })}/></label>}
        </div>
        <label className="local-tools-field">{python ? ui("Python 环境") : ui("查找位置")}<select value={mode} onChange={e => {
          const nextMode = e.target.value as typeof mode;
          setMode(nextMode); setDraft({ ...draft, path: undefined }); setError('');
          if (nextMode === 'environment' && envs === null) void environments();
        }}>
          {!pathRequired && <option value="auto">{ui("自动查找")}</option>}
          {python && <option value="environment">{ui("按名称选择本机环境")}</option>}
          <option value="manual">{ui("指定完整路径")}</option>
        </select></label>
        {mode === 'environment' && <>
          {reading ? <p role="status">{ui("正在查找本机环境…")}</p> : envs?.length ?
            <label className="local-tools-field">{ui("已发现的环境")}<select required value={draft.path ?? ''} onChange={e => setDraft({ ...draft, path: e.target.value })}>
              <option value="">{ui("请选择环境")}</option>
              {envs.map(env => <option value={env.path} key={env.path}>{env.label} · {env.path}</option>)}
            </select></label> : envs && <p>{ui("没有找到可选环境，可切换到「指定完整路径」。")}</p>}
          <button type="button" className="text-button" onClick={() => void environments()}>{ui("重新查找环境")}</button>
        </>}
        {mode === 'manual' && <div className="local-tools-path-field">
          <label className="local-tools-field">{python ? ui("Python 解释器路径") : draft.kind === 'conda' ? ui("Conda 可执行文件路径") : ui("应用路径")}
            <input required placeholder={ui("选择文件或输入完整路径")} value={draft.path ?? ''} onChange={e => setDraft({ ...draft, path: e.target.value })}/></label>
          {toolPicker() && <button className="button secondary" type="button" onClick={() => void pickPath()}><FolderOpen size={14}/>{ui("选择文件")}</button>}
        </div>}
      </>}
      {error && <p className="local-tool-fail" role="alert">{error}</p>}
      <div className="local-tools-actions"><button type="button" className="text-button" onClick={cancel}>{ui("取消")}</button>
        <button className="button primary" disabled={!draft || (mode !== 'auto' && !draft.path?.trim())}>{ui("保存检查项")}</button></div>
    </fieldset>
  </form>;
}

type Checked = { definition: string; item: PersonalCheckResult; at: string };
function definition(item: PersonalCheck) {
  return JSON.stringify([item.name, item.kind, item.module, item.path]);
}

export function LocalToolDiscoveryPanel({ request, state, busy, save }: {
  request: Request; state: LocalToolsState | null; busy: boolean; save: (item: PersonalCheckResult) => void;
}) {
  const [list, setList] = useState<Checklist | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState('');
  const [pending, setPending] = useState('');
  const [results, setResults] = useState<Record<string, Checked>>({});
  const lock = useRef(false);
  const blocked = !!pending || busy;

  useEffect(() => {
    let active = true;
    setList(null); setResults({}); setError('');
    request<Checklist>(endpoint).then(next => { if (active) setList(next); })
      .catch(e => { if (active) setError(errorMessage(e)); });
    return () => { active = false; };
  }, [request, attempt]);

  async function action(key: string, execute: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true; setPending(key); setError('');
    try { await execute(); } catch (e) { setError(errorMessage(e)); }
    finally { lock.current = false; setPending(''); }
  }

  function edit(id: string | null) {
    setEditing(id); setRemoving(''); setError('');
  }

  function change(body: { action: 'upsert'; item: PersonalCheck } | { action: 'remove'; id: string }) {
    void action('save', async () => {
      const next = await request<Checklist>(endpoint, body);
      const id = body.action === 'upsert' ? body.item.id : body.id;
      setResults(old => { const updated = { ...old }; delete updated[id]; return updated; });
      setList(next); edit(null);
    });
  }

  function check(id?: string) {
    if (!list) return;
    const selected = id ? list.items.filter(item => item.id === id) : list.items;
    void action(id ? 'check:' + id : 'all', async () => {
      setResults(old => { const next = { ...old }; for (const item of selected) delete next[item.id]; return next; });
      const report = await request<PersonalCheckReport>(endpoint + '/run', id ? { id } : {});
      const checked: Record<string, Checked> = {};
      for (const item of selected) {
        const result = report.items.find(entry => entry.id === item.id && entry.kind === item.kind &&
          entry.name === item.name && entry.module === item.module && (!item.path || entry.path === item.path));
        if (result) checked[item.id] = { definition: definition(item), item: result, at: report.checkedAt };
      }
      setResults(old => ({ ...old, ...checked }));
    });
  }

  return <div className="local-tool-discovery">
    <header className="local-tools-header">
      <div className="connection-icon"><Box size={22}/></div>
      <div className="local-tools-intro"><h2 id="local-tools-heading">{ui("本机工具")}</h2>
        <p>{list?.items.length ? ui("检查你选用的软件和 Python 环境。") : ui("把需要的软件或 Python 库加入个人检查清单。")}</p></div>
      {list && <div className="local-tools-actions">
        <button className={'button ' + (list.items.length ? 'secondary' : 'primary')} type="button" disabled={blocked || editing !== null} onClick={() => edit('')}><Plus size={15}/>{ui("添加检查项")}</button>
        {!!list.items.length && <button type="button" className="button primary" disabled={blocked || editing !== null} onClick={() => check()}><Search size={15}/>{pending === 'all' ? ui("正在检查…") : ui("检查全部")}</button>}
      </div>}
    </header>
    {!list && !error && <p role="status">{ui("正在读取个人清单…")}</p>}
    {error && <p role="alert" className="local-tool-fail">{error} {!list && <button className="text-button" type="button" onClick={() => setAttempt(n => n + 1)}>{ui("重新读取")}</button>}</p>}
    {list && editing === '' && <CheckEditor items={list.items} busy={blocked} request={request} submit={item => change({ action: 'upsert', item })} cancel={() => edit(null)}/>}
    {!!list?.items.length && <ul className="local-tools-list personal-check-list" aria-label={ui("个人检查清单")}>
      {list.items.map(item => {
        const checked = results[item.id]?.definition === definition(item) ? results[item.id] : undefined;
        const result = checked?.item;
        return <li key={item.id} aria-label={item.name}>
          <div className="local-tool-row">
            <div><div className="personal-check-title"><strong>{item.name}</strong><span data-state={result?.status}>{result ? status[result.status] : ui("待检查")}</span></div>
              <p>{item.kind === 'python' ? ui("Python 库 · ") + item.module : kinds[item.kind]} · {item.path ? ui("已指定位置") : ui("自动查找")}</p>
              {(item.path || result?.path) && <code>{result?.path ?? item.path}</code>}
            </div>
            <div className="local-tools-actions">
              <button type="button" className="text-button" disabled={blocked || editing !== null} onClick={() => check(item.id)}>{pending === 'check:' + item.id ? ui("检查中…") : ui("检查")}</button>
              <button type="button" className="text-button" disabled={blocked || editing !== null} onClick={() => edit(item.id)}>{ui("编辑")}</button>
              <button type="button" className="text-button" disabled={blocked || editing !== null} onClick={() => setRemoving(item.id)}>{ui("移除")}</button>
            </div>
          </div>
          {result && checked && <div className="personal-check-result">
            <p>{result.message} <time dateTime={checked.at}>{new Date(checked.at).toLocaleTimeString([], { hour: '2-digit', minute:'2-digit' })}</time></p>
            {state?.enabled && result.status === 'found' && result.path && (isDiscoveredToolSaved(state.tools, result) ?
              <span className="tool-already-saved"><CheckCircle2 size={13}/>{ui("已共享")}</span> :
              <button type="button" className="text-button" disabled={blocked || editing !== null} onClick={() => save(result)}>{ui("保存供助手使用")}</button>)}
          </div>}
          {editing === item.id && <CheckEditor original={item} items={list.items} busy={blocked} request={request} submit={value => change({ action: 'upsert', item: value })} cancel={() => edit(null)}/>}
          {removing === item.id && <div className="local-tools-confirm">{ui("从个人清单移除「")}{item.name}」？
            <button type="button" disabled={blocked} className="text-button" onClick={() => setRemoving('')}>{ui("取消")}</button>
            <button type="button" disabled={blocked} className="button secondary" onClick={() => change({ action: 'remove', id: item.id })}>{ui("确认移除")}</button>
          </div>}
        </li>;
      })}
    </ul>}
  </div>;
}
