import { ui } from './interface-language';
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, FolderOpen, Plus, RefreshCw } from 'lucide-react';
import type { PersonalCheck } from './personal-checks';
import type { EnvironmentInput, EnvironmentPreview, ProjectRun } from './project-setup';
import './project-environment.css';

type Request = <T>(path: string, body?: unknown) => Promise<T>;
type Form = {
  kind: EnvironmentInput['kind']; directory: string; name: string; executable: string;
  selected: Record<string, string>; extra: { key: string; name: string }[];
};
type SavedRun = { id: string; form: Form; bound: boolean };
const api = 'v1/project-environments/';
const memoryKey = 'chasey.project-environment.recent-run';
const defaults = { venv: '.venv', conda: '.chasey-env' };
const initial: Form = { kind: 'venv', directory: '', name: defaults.venv, executable: '', selected: {}, extra: [] };

function remembered(): SavedRun | null {
  try {
    const data = JSON.parse(sessionStorage.getItem(memoryKey) ?? 'null') as SavedRun | null;
    return data?.id && data.form && Array.isArray(data.form.extra) && data.form.selected ? data : null;
  } catch { return null; }
}
function remember(record: SavedRun | null) {
  try {
    if (record) sessionStorage.setItem(memoryKey, JSON.stringify(record));
    else sessionStorage.removeItem(memoryKey);
  } catch { /* This window can still monitor the run while session storage is unavailable. */ }
}
function picker() {
  type Bridge = { postMessage(message: { action: 'choose-directory' }): Promise<string | null> };
  return (window as Window & { webkit?: { messageHandlers?: { chaseyLocalAssistant?: Bridge } } }).webkit?.messageHandlers?.chaseyLocalAssistant;
}
function problem(e: unknown) {
  return e instanceof Error ? e.message : '操作未完成，请重试。';
}
function packageList(form: Form): string[] {
  const names = [...Object.values(form.selected), ...form.extra.map(item => item.name)];
  const packages = new Map<string, string>();
  for (const value of names) {
    const name = value.trim();
    const key = name.toLowerCase().replace(/[-_.]+/g, '-');
    if (name && !packages.has(key)) packages.set(key, name);
  }
  return [...packages.values()];
}

export function ProjectEnvironmentSetup({ request, onBound }: { request: Request; onBound?: () => void }) {
  const [open, setOpen] = useState(false);
  const [record, setRecord] = useState<SavedRun | null>(remembered);
  const [form, setForm] = useState<Form>(() => record?.form ?? initial);
  const [libraries, setLibraries] = useState<PersonalCheck[] | null>(null);
  const [listError, setListError] = useState('');
  const [listAttempt, setListAttempt] = useState(0);
  const [preview, setPreview] = useState<EnvironmentPreview | null>(null);
  const [run, setRun] = useState<ProjectRun | null>(null);
  const [pollError, setPollError] = useState('');
  const [pollAttempt, setPollAttempt] = useState(0);
  const [error, setError] = useState('');
  const [pending, setPending] = useState('');
  const locked = useRef(false);
  const editing = !record && !preview;
  const id = record?.id;
  const status = run?.status;
  const waitingForLibraries = !libraries && (!listError || Object.keys(form.selected).length > 0);

  useEffect(() => {
    if (!open || !editing) return;
    let active = true;
    setListError(''); setLibraries(null);
    request<{items: PersonalCheck[]}>('v1/personal-checks').then(({items}) => {
      if (!active) return;
      const available = items.filter(item => item.kind === 'python' && item.module);
      setLibraries(available);
      setForm(old => {
        const selected = Object.fromEntries(Object.entries(old.selected).filter(([key]) => available.some(item => item.id === key)));
        return { ...old, selected };
      });
    }).catch(e => { if (active) setListError(problem(e)); });
    return () => { active = false; };
  }, [open, editing, listAttempt, request]);

  useEffect(() => {
    if (!open || !id || (status && status !== 'running')) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const current = await request<ProjectRun>(api + 'runs/' + encodeURIComponent(id!));
        if (!active) return;
        if (current.id !== id) throw Error(ui("返回的执行记录与当前项目环境不一致。"));
        setRun(current); setPollError('');
        if (current.status === 'running') timer = setTimeout(poll, 1200);
      } catch (e) {
        if (active) { setPollError(problem(e)); timer = setTimeout(poll, 5000); }
      }
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [open, id, status, pollAttempt, request]);

  async function act(key: string, task: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true; setPending(key); setError('');
    try { await task(); }
    catch (e) { setError(problem(e)); }
    finally { setPending(''); locked.current = false; }
  }

  function update<K extends keyof Form>(key: K, value: Form[K]) {
    setForm(old => ({ ...old, [key]: value })); setError('');
  }

  function showPreview() {
    void act('preview', async () => {
      const input: EnvironmentInput = { directory: form.directory.trim(), name: form.name.trim(),
        kind: form.kind, packages: packageList(form), ...(form.executable.trim() && { executable: form.executable.trim() }) };
      setPreview(await request<EnvironmentPreview>(api + 'preview', input));
    });
  }

  function start() {
    if (!preview) return;
    void act('start', async () => {
      const current = await request<ProjectRun>(api + 'start', { previewId: preview.id });
      const saved = { id: current.id, form, bound: false };
      remember(saved); setRecord(saved); setRun(current); setPreview(null); setPollError('');
    });
  }

  function back() {
    remember(null); setRecord(null); setRun(null); setPreview(null); setError(''); setPollError('');
  }

  function bind() {
    if (!record || run?.status !== 'succeeded') return;
    void act('bind', async () => {
      await request(api + 'bind', { runId: record.id, ids: Object.keys(record.form.selected) });
      const saved = { ...record, bound: true };
      remember(saved); setRecord(saved); onBound?.();
    });
  }

  return <section className="project-environment" id="project-environment-section" aria-labelledby="project-environment-heading">
    <h3 id="project-environment-heading"><button type="button" className="project-environment-toggle"
      aria-expanded={open} aria-controls="project-environment-body" onClick={() => setOpen(value => !value)}>
      {open ? <ChevronDown size={16}/> : <ChevronRight size={16}/>}{ui("为项目创建 Python 环境")}
    </button></h3>
    {open && <div id="project-environment-body" className="project-environment-body">
      {editing && <form onSubmit={e => { e.preventDefault(); showPreview(); }}>
        <p>{ui("在项目文件夹里新建一个环境，可以一起安装项目需要的 Python 库。")}</p>
        <fieldset disabled={!!pending} className="project-environment-fields">
          <div className="local-tools-path-field">
            <label className="local-tools-field">{ui("本机项目文件夹")}<input required value={form.directory} placeholder={ui("输入已有项目的完整路径")} onChange={e => update('directory', e.target.value)}/></label>
            {picker() && <button type="button" className="button secondary" onClick={() => void act('choose', async () => {
              const directory = await picker()?.postMessage({ action: 'choose-directory' }); if (directory) update('directory', directory);
            })}><FolderOpen size={14}/>{ui("选择文件夹")}</button>}
          </div>
          <div className="local-tools-fields">
            <label className="local-tools-field">{ui("创建方式")}<select value={form.kind} onChange={e => {
              const kind = e.target.value as Form['kind'];
              setForm(old => ({ ...old, kind, name: old.name === defaults[old.kind] ? defaults[kind] : old.name, executable: '' })); setError('');
            }}><option value="venv">{ui("Python 自带的 venv")}</option><option value="conda">Conda</option></select></label>
            <label className="local-tools-field">{ui("环境文件夹名")}<input required value={form.name} onChange={e => update('name', e.target.value)}/></label>
          </div>
          <details className="project-environment-executable"><summary>{ui("指定")}{form.kind === 'venv' ? ' Python' : ' Conda'} {ui("程序（可选）")}</summary>
            <label className="local-tools-field">{ui("可执行文件完整路径")}<input value={form.executable} placeholder={ui("留空时在本机自动查找")} onChange={e => update('executable', e.target.value)}/></label>
          </details>
          <div className="project-environment-packages">
            <h4>{ui("要安装的 Python 库")} <small>{ui("可选")}</small></h4>
            {!libraries && !listError && <p role="status">{ui("正在读取个人清单…")}</p>}
            {listError && <p role="alert" className="local-tool-fail">{listError} <button type="button" className="text-button" onClick={() => setListAttempt(n => n + 1)}>{ui("重新读取清单")}</button></p>}
            {libraries?.map(library => {
              const selected = Object.hasOwn(form.selected, library.id);
              return <div key={library.id} className="project-environment-package">
                <label className="project-environment-choice"><input type="checkbox" checked={selected} onChange={e => {
                  const next = { ...form.selected };
                  if (e.target.checked) next[library.id] = library.module!;
                  else delete next[library.id];
                  update('selected', next);
                }}/><span>{library.name}<small>{ui("导入名")} {library.module}{library.path && ' · ' + library.path}</small></span></label>
                {selected && <label className="local-tools-field">{ui("PyPI 包名")}<input required value={form.selected[library.id]} onChange={e => update('selected', { ...form.selected, [library.id]: e.target.value })}/></label>}
              </div>;
            })}
            {form.extra.map(extra => <div className="project-environment-package" key={extra.key}>
              <label className="local-tools-field">{ui("其他 PyPI 包名")}<input required placeholder={ui("例如 numpy")} value={extra.name} onChange={e => update('extra', form.extra.map(item => item.key === extra.key ? { ...item, name: e.target.value } : item))}/></label>
              <button type="button" className="text-button" onClick={() => update('extra', form.extra.filter(item => item.key !== extra.key))}>{ui("移除")}</button>
            </div>)}
            <button type="button" className="text-button" onClick={() => update('extra', [...form.extra, { key: crypto.randomUUID(), name: '' }])}><Plus size={14}/>{ui("添加其他库")}</button>
          </div>
          <div className="local-tools-actions"><button className="button secondary" disabled={!form.name.trim() || !form.directory.trim() || waitingForLibraries}>{pending === 'preview' ? ui("正在预览…") : ui("预览安装方案")}</button></div>
        </fieldset>
      </form>}
      {preview && <div className="project-environment-plan">
        <h4>{ui("安装预览")}</h4>
        <dl><dt>{ui("新环境位置")}</dt><dd><code>{preview.target}</code></dd>
          <dt>{ui("创建方式")}</dt><dd>{preview.kind === 'venv' ? 'venv' : 'Conda'} · <code>{preview.executable}</code></dd>
          <dt>{ui("安装的 Python 库")}</dt><dd>{preview.packages.length ? preview.packages.join('、') : ui("仅创建环境")}</dd>
        </dl>
        <div className="local-tools-actions">
          <button type="button" className="text-button" disabled={!!pending} onClick={() => { setPreview(null); setError(''); }}>{ui("返回修改")}</button>
          <button type="button" className="button primary" disabled={!!pending} onClick={start}>{pending === 'start' ? ui("正在启动…") : ui("确认创建并安装")}</button>
        </div>
      </div>}
      {record && <div className="project-environment-plan">
        <h4>{run?.status === 'succeeded' ? ui("项目环境已创建") : run?.status === 'failed' ? ui("环境创建未完成") : ui("正在准备项目环境")}</h4>
        {run && <><p role="status">{run.stage}</p><code>{run.target}</code></>}
        {!run && !pollError && <p role="status">{ui("正在读取安装进度…")}</p>}
        {pollError && <p role="alert" className="local-tool-fail">{pollError} <button className="text-button" type="button" onClick={() => setPollAttempt(n => n + 1)}><RefreshCw size={13}/>{ui("重新查询进度")}</button> <button className="text-button" type="button" onClick={back}>{ui("返回配置")}</button></p>}
        {run?.status === 'failed' && <><p className="local-tool-fail" role="alert">{run.error || ui("请检查项目位置和所选程序，再重新预览。")}</p>
          <div><button type="button" className="button secondary" onClick={back}>{ui("修改后重试")}</button></div></>}
        {run?.status === 'succeeded' && <>
          <dl><dt>{ui("新环境的 Python 解释器")}</dt><dd><code>{run.interpreter}</code></dd></dl>
          {record.bound && <p className="local-tool-pass" role="status">{ui("所选检查项已使用这个解释器。")}</p>}
          <div className="local-tools-actions">
            {!record.bound && Object.keys(record.form.selected).length > 0 && <button type="button" className="button primary" disabled={!!pending} onClick={bind}>{ui("让所选检查项使用此环境")}</button>}
            <button type="button" className="text-button" disabled={!!pending} onClick={() => { back(); setForm(initial); }}>{ui("创建其他环境")}</button>
          </div>
        </>}
      </div>}
      {error && <p className="local-tool-fail" role="alert">{error}</p>}
    </div>}
  </section>;
}
