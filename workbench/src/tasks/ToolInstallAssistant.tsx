import { ui } from './interface-language';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ChevronDown, ChevronRight, Download, ExternalLink, FolderOpen, Sparkles } from 'lucide-react';
import { localAssistants, openLocalClient } from './LocalAssistant';
import type { AssistantChoiceId } from './assistant-choice';
import { presetViewer, type PersonalCheck } from './personal-checks';
import type { InstallAssistant, ToolDownload, ToolInstallAdvice, ToolInstallQuery, ToolInstallReport } from './tool-install';
import './tool-install-assistant.css';

type Request = <T>(path: string, body?: unknown) => Promise<T>;
const endpoint = 'v1/tool-install/';
const labels = { vesta: 'VESTA', ovito: 'OVITO', python: 'Python', conda: 'Conda', ase: 'ASE', pymatgen: 'pymatgen', pypi: ui("其他 Python 库") } as const;
type Preset = keyof typeof labels;
const downloadKey = 'chasey.tool-install.download';
const message = (error: unknown) => error instanceof Error ? error.message : '暂时无法完成请求，请重试。';

function queryFor(choice: string, item: PersonalCheck | undefined, distribution: string): ToolInstallQuery {
  if (item) {
    if (item.kind === 'python') return { tool: 'pypi', checkId: item.id, distribution: distribution.trim() };
    if (item.kind === 'interpreter') return { tool: 'python', checkId: item.id };
    if (item.kind === 'conda') return { tool: 'conda', checkId: item.id };
    return { tool: presetViewer(item) ?? 'other', checkId: item.id };
  }
  if (choice === 'ase' || choice === 'pymatgen') return { tool: 'pypi', distribution: choice };
  if (choice === 'python' || choice === 'conda' || choice === 'vesta' || choice === 'ovito') return { tool: choice };
  return { tool: 'pypi', distribution: distribution.trim() };
}

function safeUrl(value?: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* Only render a valid, verified web address returned by the source lookup. */ }
}

function displayBytes(bytes: number) {
  return bytes < 1024 * 1024 ? Math.round(bytes / 1024) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

function DownloadToFolder({ request, report }: { request: Request; report: ToolInstallReport | null }) {
  const picker = (window as Window & { webkit?: { messageHandlers?: { chaseyLocalAssistant?: { postMessage: (input: { action: 'choose-directory' }) => Promise<string | null> } } } }).webkit?.messageHandlers?.chaseyLocalAssistant;
  const [directory, setDirectory] = useState('');
  const [choosing, setChoosing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [id, setId] = useState(() => { try { return sessionStorage.getItem(downloadKey) || ''; } catch { return ''; } });
  const [run, setRun] = useState<ToolDownload | null>(null);
  const [retry, setRetry] = useState(0);
  const [requestError, setRequestError] = useState('');
  const [pollError, setPollError] = useState('');
  const pending = starting || (!!id && (!run || run.status === 'running'));
  const artifact = report?.release.artifact;
  const direct = safeUrl(artifact?.url);

  useEffect(() => {
    if (!id) return;
    let current = true, timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = await request<ToolDownload>(endpoint + 'downloads/' + encodeURIComponent(id));
        if (!current) return;
        setPollError(''); setRun(next);
        if (next.status === 'running') timer = setTimeout(() => void load(), 900);
      } catch (error) { if (current) setPollError(message(error)); }
    }
    void load();
    return () => { current = false; clearTimeout(timer); };
  }, [request, id, retry]);

  async function choose() {
    if (!picker) return;
    setChoosing(true); setRequestError('');
    try { const path = await picker.postMessage({ action: 'choose-directory' }); if (path) setDirectory(path); }
    catch (error) { setRequestError(message(error)); }
    finally { setChoosing(false); }
  }
  async function start(event: FormEvent) {
    event.preventDefault();
    if (!report || !artifact || !direct || !directory.trim() || pending) return;
    setStarting(true); setRequestError(''); setPollError('');
    try {
      const next = await request<ToolDownload>(endpoint + 'download', { reportId: report.id, directory: directory.trim() });
      try { sessionStorage.setItem(downloadKey, next.id); } catch { /* The transfer also works without session storage. */ }
      setRun(next); setId(next.id);
    } catch (error) { setRequestError(message(error)); }
    finally { setStarting(false); }
  }
  function forget() {
    try { sessionStorage.removeItem(downloadKey); } catch { /* Optional history. */ }
    setId(''); setRun(null); setPollError('');
  }
  if ((!artifact || !direct) && !id) return null;
  return <div className="tool-download-panel">
    {artifact && direct && <form className="tool-install-query" onSubmit={start}>
      <label className="local-tools-field">{ui("保存安装包的文件夹")}<input required value={directory} placeholder={ui("输入已有文件夹的完整路径")}
        onChange={e => { setDirectory(e.target.value); setRequestError(''); }}/></label>
      {picker && <button type="button" className="button secondary" disabled={choosing || pending} onClick={() => void choose()}><FolderOpen size={14}/>{ui("选择文件夹")}</button>}
      <button className="button secondary" disabled={choosing || pending || !directory.trim()}><Download size={14}/>{starting ? ui("正在开始下载…") : ui("帮我下载到这里")}</button>
    </form>}
    {requestError && <p role="alert" className="local-tool-fail">{requestError}</p>}
    {id && <div className="tool-transfer-status">
      {run && <div role="status">
        <strong>{run.status === 'succeeded' ? ui("安装包已保存") : run.status === 'failed' ? ui("下载未完成") : ui("正在下载")}</strong>
        <code>{run.path}</code>
        {run.status === 'running' && <><progress aria-label={ui("下载进度")} value={run.total ? run.received : undefined} max={run.total || undefined}/><span>{ui("已下载")} {displayBytes(run.received)}{run.total ? ' / ' + displayBytes(run.total) : ''}</span></>}
        {run.error && <p className="local-tool-fail">{run.error}</p>}
      </div>}
      {!run && !pollError && <p role="status">{ui("正在读取下载进度…")}</p>}
      {pollError && <p role="alert" className="local-tool-fail">{pollError} <button type="button" className="text-button" onClick={() => setRetry(n => n + 1)}>{ui("重新读取进度")}</button></p>}
      {(pollError || run && run.status !== 'running') && <button type="button" className="text-button" onClick={forget}>{ui("收起下载记录")}</button>}
    </div>}
  </div>;
}

function ReleaseFacts({ report }: { report: ToolInstallReport }) {
  const { release, installed } = report;
  const page = safeUrl(release.page);
  const direct = safeUrl(release.artifact?.url);
  return <section className="tool-release-card" aria-label={report.name + ui(" 版本检查")}>
    <h4>{report.name}</h4>
    <dl className="tool-release-versions">
      <div><dt>{ui("本机版本")}</dt><dd>{installed.version || ({ found: '已找到，版本待确认', missing: '未找到', unchecked: '待确认' })[installed.status]}</dd></div>
      <div><dt>{ui("官方版本")}</dt><dd>{release.version || ui("待确认")}</dd></div>
    </dl>
    <p>{report.comparison}</p>
    <p>{installed.message}{installed.path && <><br/><code>{installed.path}</code></>}</p>
    <p>{ui("来源 ·")} {release.source}{release.note && <><br/>{release.note}</>}</p>
    {release.artifact && direct && <p>{ui("安装包 ·")} <code>{release.artifact.fileName}</code>{release.artifact.bytes ? ' · ' + displayBytes(release.artifact.bytes) : ''}</p>}
    {(page || direct) && <div className="tool-install-actions">
      {page && <a href={page} target="_blank" rel="noopener noreferrer">{ui("打开官方下载页")}<ExternalLink size={13}/></a>}
      {direct && <a href={direct} target="_blank" rel="noopener noreferrer">{ui("自行下载安装包")}<ExternalLink size={13}/></a>}
    </div>}
  </section>;
}

function AssistantAnswer({ answer, provider, name }: { answer: ToolInstallAdvice; provider: InstallAssistant; name: string }) {
  const [notice, setNotice] = useState(''), [openText, setOpenText] = useState(false);
  const canOpen = provider === 'claude' || provider === 'harness';
  async function handoff() {
    setNotice('');
    try { await navigator.clipboard.writeText(answer.text); }
    catch { setOpenText(true); setNotice(ui("请选择下方文字并复制到助手会话。")); return; }
    if (canOpen) {
      try { await openLocalClient(provider); }
      catch { setNotice(ui("请求已复制，请打开 ") + name + ui(" 并粘贴。")); return; }
    }
    setNotice(ui("请求已复制，请在 ") + name + ui(" 会话中粘贴发送。"));
  }
  if (answer.mode === 'generated') return <section className="tool-release-card" aria-label={ui("AI 建议")}>
    <h4>{name} {ui("的建议")}</h4><p className="tool-ai-answer">{answer.text}</p>
  </section>;
  return <section className="tool-release-card" aria-label={ui("转交本机助手")}>
    <h4>{ui("交给")} {name} {ui("继续")}</h4><p>{ui("复制这次检查结果和问题，在助手会话里获取安装建议。")}</p>
    <div className="tool-install-actions"><button type="button" className="button secondary" onClick={() => void handoff()}>{canOpen ? ui("复制并打开 ") + name : ui("复制给 ") + name}</button></div>
    {notice && <p role="status">{notice}</p>}
    {openText && <label className="local-tools-field">{ui("复制给助手的请求")}<textarea readOnly value={answer.text} onFocus={e => e.target.select()}/></label>}
  </section>;
}

export function ToolInstallAssistant({ request, assistant = 'none', assistantName, onConfigureAssistant }: {
  request: Request; assistant?: AssistantChoiceId; assistantName?: string; onConfigureAssistant?: () => void;
}) {
  const name = assistant === 'custom' ? assistantName?.trim() || '自定义助手' : assistant === 'none' ? '' : localAssistants[assistant];
  function configure() {
    if (onConfigureAssistant) { onConfigureAssistant(); return; }
    const heading = document.getElementById('local-assistant-heading');
    heading?.scrollIntoView?.({ block: 'start' });
    heading?.closest('section')?.querySelector('select')?.focus({ preventScroll: true });
  }
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PersonalCheck[]>([]);
  const [listError, setListError] = useState(''), [listRetry, setListRetry] = useState(0);
  const [choice, setChoice] = useState('vesta'), [distribution, setDistribution] = useState('');
  const [channel, setChannel] = useState<'stable' | 'development'>('stable');
  const [report, setReport] = useState<ToolInstallReport | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [advice, setAdvice] = useState<ToolInstallAdvice | null>(null), [aiError, setAiError] = useState(''), [asking, setAsking] = useState(false);
  const sequence = useRef(0);
  const adviceSequence = useRef(0);
  // Changing the addressee invalidates earlier requests, even when switching back to the same name.
  useLayoutEffect(() => {
    setAdvice(null); setAsking(false); setAiError('');
    return () => { adviceSequence.current++; };
  }, [assistant, name]);
  const item = items.find(i => 'saved-' + i.id === choice);
  const isVesta = choice === 'vesta' || item?.kind === 'app' && presetViewer(item) === 'vesta';
  const editDistribution = choice === 'pypi' || item?.kind === 'python';
  useEffect(() => {
    if (!open) return;
    let current = true;
    request<{ items: PersonalCheck[] }>('v1/personal-checks').then(data => {
      if (!current) return;
      setItems(data.items); setListError('');
    }).catch(e => { if (current) setListError(message(e)); });
    return () => { current = false; };
  }, [open, request, listRetry]);

  function clear() {
    sequence.current++; adviceSequence.current++;
    setReport(null); setError(''); setAdvice(null); setAiError(''); setAsking(false); setBusy(false);
  }
  function select(value: string) {
    clear(); setChoice(value); setChannel('stable'); setDistribution(items.find(i => 'saved-' + i.id === value)?.module || '');
  }
  async function ask(facts: ToolInstallReport) {
    if (assistant === 'none') return;
    const token = ++adviceSequence.current;
    setAsking(true); setAiError(''); setAdvice(null);
    try {
      const next = await request<ToolInstallAdvice>(endpoint + 'advice', { reportId: facts.id, assistant });
      if (adviceSequence.current === token) setAdvice(next);
    } catch (err) { if (adviceSequence.current === token) setAiError(message(err)); }
    finally { if (adviceSequence.current === token) setAsking(false); }
  }
  async function inspect(event: FormEvent) {
    event.preventDefault();
    if (busy || editDistribution && !distribution.trim() || choice.startsWith('saved-') && !item) return;
    clear();
    const token = sequence.current, addressee = adviceSequence.current;
    setBusy(true);
    try {
      const query = queryFor(choice, item, distribution);
      if (isVesta) query.channel = channel;
      const facts = await request<ToolInstallReport>(endpoint + 'inspect', query);
      if (sequence.current !== token) return;
      setReport(facts);
      if (adviceSequence.current === addressee) void ask(facts);
    } catch (err) { if (sequence.current === token) setError(message(err)); }
    finally { if (sequence.current === token) setBusy(false); }
  }

  return <section className="tool-install-assistant" aria-labelledby="tool-install-heading">
    <h3 id="tool-install-heading"><button type="button" className="tool-install-toggle" aria-expanded={open} aria-controls="tool-install-content" onClick={() => setOpen(value => !value)}>
      {open ? <ChevronDown size={15}/> : <ChevronRight size={15}/>}<Sparkles size={15}/>{ui("AI 安装助手")}
    </button></h3>
    {open && <div id="tool-install-content" className="tool-install-body">
      {assistant === 'none'
        ? <p>{ui("可以直接检查版本、下载官方安装包。需要 AI 建议时，先")}<button type="button" className="text-button" onClick={configure}>{ui("选择本机助手")}</button>。</p>
        : <p>{ui("选择工具，查看本机版本、官方安装包和")}{assistant === 'custom' ? ui("可复制给 ") + name + ui(" 的检查结果") : ui("来自 ") + name + ui(" 的安装建议")}。</p>}
      <form className="tool-install-query" onSubmit={inspect}>
        <label className="local-tools-field">{ui("要检查的工具")}<select value={choice} onChange={e => select(e.target.value)}>
          {items.length > 0 && <optgroup label={ui("个人检查清单")}>{items.map(i => <option key={i.id} value={'saved-' + i.id}>{i.name}{i.path ? ' · ' + i.path : ''}</option>)}</optgroup>}
          <optgroup label={ui("常用工具")}>{(Object.keys(labels) as Preset[]).map(key => <option key={key} value={key}>{labels[key]}</option>)}</optgroup>
        </select></label>
        {isVesta && <label className="local-tools-field">{ui("版本渠道")}<select value={channel} onChange={e => { clear(); setChannel(e.target.value as typeof channel); }}>
          <option value="stable">{ui("稳定版")}</option><option value="development">{ui("开发版")}</option>
        </select></label>}
        {editDistribution && <label className="local-tools-field">{ui("PyPI 发行包名")}<input required value={distribution} placeholder={ui("例如 scikit-learn")} maxLength={180}
          onChange={e => { clear(); setDistribution(e.target.value); }}/></label>}
        <button type="submit" className="button primary" disabled={busy || editDistribution && !distribution.trim() || choice.startsWith('saved-') && !item}>
          <Sparkles size={14}/>{busy ? ui("正在核对…") : ui("检查版本与安装包")}
        </button>
      </form>
      {listError && <p role="alert" className="local-tool-fail">{ui("读取个人清单失败。")}<button type="button" className="text-button" onClick={() => setListRetry(n => n + 1)}>{ui("重新读取")}</button></p>}
      {error && <p role="alert" className="local-tool-fail">{error}</p>}
      {report && <ReleaseFacts report={report}/>}
      <DownloadToFolder request={request} report={report}/>
      {assistant !== 'none' && report && !asking && !aiError && !advice &&
        <button type="button" className="button secondary" onClick={() => void ask(report)}>{assistant === 'custom' ? ui("准备给 ") + name + ui(" 的检查结果") : ui("请 ") + name + ui(" 提供建议")}</button>}
      {asking && <p role="status">{assistant === 'custom' ? ui("正在准备检查结果…") : name + ui(" 正在整理安装建议…")}</p>}
      {aiError && report && <p role="alert" className="local-tool-fail">{aiError} <button type="button" className="text-button" onClick={() => void ask(report)}>{ui("重新获取 AI 建议")}</button></p>}
      {advice && assistant !== 'none' && <AssistantAnswer key={report?.id + assistant + name} answer={advice} provider={assistant} name={name}/>}
    </div>}
  </section>;
}
