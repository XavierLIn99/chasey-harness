import { ui } from './interface-language';
import { useEffect, useState, type FormEvent } from 'react';
import { FolderOpen } from 'lucide-react';
import type { ProjectAppInput, ProjectAppPreview, ProjectRun } from './project-setup';

type Request = <T>(path: string, body?: unknown) => Promise<T>;
type Picker = { postMessage: (input: { action: 'choose-directory' } | { action: 'choose-tool'; kind: 'app' }) => Promise<string | null> };
const api = 'v1/project-apps';
const sessionKey = 'chasey.project-app.last-run';
const errorText = (err: unknown) => err instanceof Error ? err.message : '配置操作未完成。';
function remember(id: string) {
  try { if (id) sessionStorage.setItem(sessionKey, id); else sessionStorage.removeItem(sessionKey); } catch { /* session storage is optional */ }
}
function lastRun() { try { return sessionStorage.getItem(sessionKey) || ''; } catch { return ''; } }

export function ProjectAppSetup({ request, onBound }: { request: Request; onBound: () => void }) {
  const picker = (window as Window & { webkit?: { messageHandlers?: { chaseyLocalAssistant?: Picker } } }).webkit?.messageHandlers?.chaseyLocalAssistant;
  const [draft, setDraft] = useState<ProjectAppInput>({ source: '', directory: '' });
  const [preview, setPreview] = useState<ProjectAppPreview>();
  const [run, setRun] = useState<ProjectRun>();
  const [runId, setRunId] = useState(lastRun);
  const [open, setOpen] = useState(false);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [bound, setBound] = useState(false);
  const pending = !!runId && (!run || run.status === 'running');

  useEffect(() => {
    if (!runId || !open) return;
    let current = true, timer: ReturnType<typeof setTimeout>;
    async function read() {
      try {
        const next = await request<ProjectRun>(api + '/runs/' + encodeURIComponent(runId));
        if (!current) return;
        setRun(next); setError('');
        if (next.status === 'running') timer = setTimeout(() => void read(), 900);
      } catch (err) { if (current) setError(errorText(err)); }
    }
    void read();
    return () => { current = false; clearTimeout(timer); };
  }, [request, runId, open, retry]);

  function edit(key: keyof ProjectAppInput, value: string) {
    setDraft(old => ({ ...old, [key]: value })); setPreview(undefined); setError('');
  }

  async function pick(key: keyof ProjectAppInput) {
    if (!picker) return;
    setBusy(true);
    try {
      const value = await picker.postMessage(key === 'source' ? { action: 'choose-tool', kind: 'app' } : { action: 'choose-directory' });
      if (value) edit(key, value);
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }

  async function showPreview(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setPreview(undefined);
    try { setPreview(await request<ProjectAppPreview>(api + '/preview', draft)); }
    catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }

  async function install() {
    if (!preview || busy) return;
    setBusy(true); setError('');
    try {
      const next = await request<ProjectRun>(api + '/start', { previewId: preview.id });
      remember(next.id); setRun(next); setRunId(next.id); setPreview(undefined); setBound(false);
    } catch (err) { setError(errorText(err)); setPreview(undefined); } finally { setBusy(false); }
  }

  async function addToChecklist() {
    setBusy(true); setError('');
    try { await request(api + '/bind', { runId }); setBound(true); onBound(); }
    catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }

  function reset() {
    remember(''); setRunId(''); setRun(undefined); setPreview(undefined); setError(''); setBound(false);
  }

  return <details className="local-tools-sharing project-app-placement" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{ui("放置 Mac 应用")}</summary>
    {open && <div className="local-tools-sharing-body">
      <p>{ui("将 VESTA、OVITO 等应用的副本放到项目文件夹。可以从「应用程序」或已打开的安装镜像中选择 .app。")}</p>
      {!runId && <form className="local-tool-form" onSubmit={showPreview}>
        <fieldset disabled={busy}><legend>{ui("选择应用和目标文件夹")}</legend>
          <div className="local-tools-path-field"><label className="local-tools-field">{ui("来源应用")}<input required value={draft.source} placeholder="/Applications/VESTA.app" onChange={e => edit('source', e.target.value)} /></label>
            {picker && <button className="button secondary" type="button" onClick={() => void pick('source')}><FolderOpen size={14}/>{ui("选择应用")}</button>}</div>
          <div className="local-tools-path-field"><label className="local-tools-field">{ui("目标文件夹")}<input required value={draft.directory} placeholder={ui("选择或填写已有的本机文件夹")} onChange={e => edit('directory', e.target.value)} /></label>
            {picker && <button className="button secondary" type="button" onClick={() => void pick('directory')}><FolderOpen size={14}/>{ui("选择文件夹")}</button>}</div>
          <div className="local-tools-actions"><button className="button secondary" disabled={!draft.source.trim() || !draft.directory.trim()}>{ui("预览应用位置")}</button></div>
        </fieldset>
      </form>}
      {preview && !runId && <div className="project-setup-result"><strong>{ui("复制预览")}</strong>
        <p>{ui("从")} <code>{preview.source}</code></p><p>{ui("复制到")} <code>{preview.target}</code></p>
        <button type="button" className="button primary" disabled={busy} onClick={() => void install()}>{ui("确认复制应用")}</button></div>}
      {run && <div className="project-setup-result" role="status"><strong>{run.status === 'succeeded' ? ui("应用已就位") : run.stage}</strong>
        <code>{run.target}</code>{run.error && <p>{run.error}</p>}
        {run.status === 'succeeded' && <button type="button" className="button secondary" disabled={busy || bound} onClick={() => void addToChecklist()}>{bound ? ui("已加入个人清单") : ui("将这个副本加入个人清单")}</button>}
      </div>}
      {error && <p role="alert">{error} {pending && <button type="button" className="text-button" onClick={() => setRetry(n => n + 1)}>{ui("重新读取进度")}</button>}</p>}
      {runId && ((!pending && !busy) || error) && <button type="button" className="text-button" onClick={reset}>{pending ? ui("返回配置表单") : ui("配置另一个应用")}</button>}
    </div>}
  </details>;
}
