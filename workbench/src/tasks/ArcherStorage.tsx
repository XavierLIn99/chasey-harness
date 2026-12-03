import { ui } from './interface-language';
import { FileOrganizer } from './FileOrganizer';
import { FolderTreePanel } from './FolderTreePanel';
import type { FolderAssistant } from './FolderTools';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FolderOpen, FolderTree, RefreshCw, Trash2, X } from 'lucide-react';
import { clusterLabel } from './clusters';
import type { ProjectDirectory } from './project-resources';
import type { DirectoryListing } from './storage';

type Request = <T>(path: string, body?: unknown) => Promise<T>;
const preference = 'chasey.folders.v1';
type Selection = { host?: string; paths?: Record<string, string>; hiddenHosts?: string[] };
function readSelection(): Selection {
  try {
    const saved = JSON.parse(localStorage.getItem(preference) || '{}') ?? {};
    return { ...saved, hiddenHosts: Array.isArray(saved.hiddenHosts) ? saved.hiddenHosts.filter((id: unknown) => typeof id === 'string' && id !== 'local') : [] };
  } catch { return {}; }
}
function remember(host: string, path?: string, hiddenHosts?: string[]) {
  const saved = readSelection();
  try { localStorage.setItem(preference, JSON.stringify({ ...saved, host, hiddenHosts: hiddenHosts ?? saved.hiddenHosts, paths: { ...saved.paths, ...(path && { [host]: path }) } })); } catch {}
}
const hostLabel = (host: string) => host === 'local' ? '这台电脑' : clusterLabel(host);
type CacheCounts = { roots: number; branches: number };
type CachePreview = { host: string; counts?: CacheCounts; error?: string };

export function FolderPage({ request, assistant, onHosts, initialFolder }: { assistant: FolderAssistant; request: Request; onHosts: () => void; initialFolder?: ProjectDirectory }) {
  const [tab, setTab] = useState<'browse' | 'plan'>('browse');
  const [hosts, setHosts] = useState<string[]>([]);
  const [host, setHost] = useState('');
  const [openingFolder, setOpeningFolder] = useState(initialFolder);
  const [hidden, setHidden] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<CachePreview | null>(null);
  const [clearing, setClearing] = useState(false);
  const [notice, setNotice] = useState('');
  const cleanupRequest = useRef(0);
  const confirmationInFlight = useRef(false);
  useEffect(() => {
    let active = true;
    request<string[]>('storage/hosts').then(items => {
      if (!active) return;
      setHosts(items);
      const saved = readSelection();
      const hiddenHosts = saved.hiddenHosts ?? [];
      if (initialFolder) {
        setOpeningFolder(initialFolder);
        setTab('browse');
        setHidden(hiddenHosts.filter(id => id !== initialFolder.host));
        if (!items.includes(initialFolder.host)) {
          setHost(''); setError(ui("课题目录所在的主机 ") + initialFolder.host + ui(" 未登记，请在超算资源中重新添加。"));
        } else { setError(''); setHost(initialFolder.host); }
        return;
      }
      setHidden(hiddenHosts);
      const visible = items.filter(id => !hiddenHosts.includes(id));
      setHost(saved.host && visible.includes(saved.host) ? saved.host : visible[0] ?? '');
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; cleanupRequest.current++; };
  }, [request, initialFolder?.host, initialFolder?.path]);
  const visible = hosts.filter(id => !hidden.includes(id));
  const restorable = hosts.filter(id => hidden.includes(id));
  function dismissPreview() {
    cleanupRequest.current++;
    setPreview(null); setNotice('');
  }
  async function previewCache() {
    const sequence = ++cleanupRequest.current;
    setNotice(''); setPreview({ host });
    try {
      const counts = await request<CacheCounts>('storage/' + encodeURIComponent(host) + '/cache');
      if (sequence === cleanupRequest.current) setPreview({ host, counts });
    } catch (e) {
      if (sequence === cleanupRequest.current) setPreview({ host, error: (e as Error).message });
    }
  }
  async function clearCache() {
    if (!preview?.counts || preview.host !== host || confirmationInFlight.current) return;
    confirmationInFlight.current = true;
    setClearing(true);
    const sequence = ++cleanupRequest.current;
    try {
      const result = await request<{hosts: string[]}>('storage/' + encodeURIComponent(host) + '/cache', { confirmHost: host });
      const preferences = readSelection();
      const paths = { ...preferences.paths };
      delete paths[host];
      const nextHidden = (preferences.hiddenHosts ?? []).filter(id => result.hosts.includes(id));
      const nextHost = sequence === cleanupRequest.current ? 'local' : preferences.host;
      try { localStorage.setItem(preference, JSON.stringify({ ...preferences, host: nextHost, paths, hiddenHosts: nextHidden })); } catch {}
      if (sequence !== cleanupRequest.current) return;
      setOpeningFolder(undefined); setPreview(null); setHosts(result.hosts); setHidden(nextHidden); setHost('local');
      setNotice(ui("已清除 ") + hostLabel(host) + ui(" 的本机目录清单。"));
    } catch (e) {
      if (sequence === cleanupRequest.current) setPreview({ ...preview, error: (e as Error).message });
    } finally {
      confirmationInFlight.current = false;
      if (sequence === cleanupRequest.current) setClearing(false);
    }
  }
  function changeVisibility(id: string, hide: boolean) {
    setOpeningFolder(undefined); dismissPreview();
    const previous = readSelection().hiddenHosts ?? hidden;
    const next = hide ? [...new Set([...previous, id])] : previous.filter(item => item !== id);
    const selected = hide ? hosts.find(item => !next.includes(item)) ?? '' : id;
    remember(selected, undefined, next);
    setHidden(next);
    setHost(selected);
  }
  return <div className="full-page settings-page folder-page">
    <h1>{ui("文件夹")}</h1><p className="muted">{ui("选择这台电脑或一台超算，展开文件夹查看计算目录。")}</p>
    <nav className="folder-tabs" aria-label={ui("文件夹功能")}>
      <button aria-pressed={tab === 'browse'} onClick={() => setTab('browse')}>{ui("目录清单")}</button>
      <button aria-pressed={tab === 'plan'} disabled={clearing} onClick={() => { dismissPreview(); setTab('plan'); }}>{ui("共享索引与整理")}</button>
    </nav>
    {tab === 'plan' ? <FileOrganizer request={request} initial={{ host, path: readSelection().paths?.[host] ?? '' }} open={ref => {
      const next = hidden.filter(h => h !== ref.host);
      setOpeningFolder(ref); setError(''); setHidden(next); remember(ref.host, ref.path, next); setHost(ref.host); setTab('browse');
    }}/> : <>
    <section className="connection-card folder-location"><div className="connection-icon"><FolderOpen size={23}/></div><div>
      <div className="folder-location-picker"><label>{ui("文件夹位置")}<select aria-label={ui("文件夹位置")} disabled={!visible.length || clearing} value={host} onChange={e => { setOpeningFolder(undefined); setError(''); dismissPreview(); remember(e.target.value); setHost(e.target.value); }}>
        {!host && <option value="">{visible.length ? ui("选择位置…") : error ? ui("位置加载失败") : ui("暂无可选位置")}</option>}
        {visible.map(id => <option key={id} value={id}>{hostLabel(id)}</option>)}
      </select></label>
      {host && host !== 'local' && <button type="button" disabled={clearing} className="button secondary small-button" aria-label={ui("隐藏 ") + hostLabel(host)} title={ui("从文件夹的位置列表隐藏")} onClick={() => changeVisibility(host, true)}><X size={14} aria-hidden="true"/>{ui("隐藏")}</button>}
      {host && <button type="button" disabled={clearing} className="button secondary small-button" aria-expanded={!!preview} onClick={() => preview ? dismissPreview() : void previewCache()}><Trash2 size={14} aria-hidden="true"/>{ui("清除本机目录清单")}</button>}</div>
      {preview && <section className="folder-cache-preview" aria-label={ui("清除本机目录清单")}>
        <h3>{ui("清除")} {hostLabel(preview.host)} {ui("的本机目录清单？")}</h3>
        {preview.counts ? <>
          <div className="folder-cache-counts"><span>{ui("已保存的目录")} {preview.counts.roots} {ui("个")}</span><span>{ui("已缓存的子目录")} {preview.counts.branches} {ui("个")}</span></div>
          <p>{ui("清除后需要重新读取才能查看文件树。")}{host === 'local' ? ui("原始文件会保留，运行脚本时可重新登记工作目录。") : ui("原始文件和 SSH 配置会保留。如果这台超算只存在于历史清单，它将从位置列表移除。")}</p>
        </> : !preview.error && <p role="status">{ui("正在统计清单…")}</p>}
        {preview.error && <p role="alert" className="notice amber">{preview.error}</p>}
        <div className="folder-cache-actions">
          <button type="button" className="button secondary small-button" disabled={clearing} onClick={dismissPreview}>{ui("取消")}</button>
          {preview.counts && <button type="button" className="button secondary small-button folder-cache-confirm" disabled={clearing} onClick={() => void clearCache()}>{clearing ? ui("正在清除…") : ui("确认清除")}</button>}
          {preview.error && !preview.counts && <button type="button" className="text-button" onClick={() => void previewCache()}>{ui("重新统计")}</button>}
        </div>
      </section>}
      {notice && <p role="status" className="folder-cache-notice">{notice}</p>}
      <button className="text-button" disabled={clearing} onClick={onHosts}>{ui("添加或连接超算")}</button>
      {restorable.length > 0 && <details className="hidden-folder-hosts"><summary>{ui("已隐藏的超算（")}{restorable.length}）</summary>
        <ul>{restorable.map(id => <li key={id}><span>{hostLabel(id)}</span>
          <button type="button" disabled={clearing} className="text-button" aria-label={ui("恢复 ") + hostLabel(id)} onClick={() => changeVisibility(id, false)}>{ui("恢复")}</button></li>)}</ul>
      </details>}
      {error && <p role="alert">{error}</p>}
    </div></section>
    {host && !clearing && <DirectoryBrowser key={host} initialPath={openingFolder?.host === host ? openingFolder.path : undefined} host={host} request={request} assistant={assistant} onHosts={onHosts} onPlan={() => { dismissPreview(); setTab('plan'); }}/>}
    </>}
  </div>;
}

function DirectoryBrowser({ host, request, assistant, onPlan, onHosts, initialPath }: {
  host: string; initialPath?: string; request: Request; assistant: FolderAssistant; onPlan: () => void; onHosts: () => void;
}) {
  const remote = host !== 'local';
  const api = 'storage/' + encodeURIComponent(host);
  const [saved, setSaved] = useState<DirectoryListing[]>([]);
  const [path, setPath] = useState('');
  const [selected, setSelected] = useState('');
  const [switching, setSwitching] = useState(false);
  const [selection, setSelection] = useState({ revision: 0, fresh: false });
  const [loading, setLoading] = useState(true);
  const [activity, setActivity] = useState<'home' | 'directory' | 'picker' | null>(null);
  const [error, setError] = useState<{ home?: boolean; message: string } | null>(null);
  const openSequence = useRef(0);
  const picker = (window as Window & { webkit?: { messageHandlers?: { chaseyLocalAssistant?: {
    postMessage: (input: { action: 'choose-directory' }) => Promise<string | null>;
  } } } }).webkit?.messageHandlers?.chaseyLocalAssistant;

  const choose = useCallback((directory: string, fresh = false) => {
    setSelected(directory); setPath(directory); setError(null);
    setSwitching(!directory);
    setSelection(previous => ({ revision: previous.revision + 1, fresh }));
    remember(host, directory);
  }, [host]);

  // Explicit navigation and typing supersede any pending automatic home request.
  const fetchDirectory = useCallback(async (directory?: string) => {
    const home = directory === undefined;
    const sequence = ++openSequence.current;
    setActivity(home ? 'home' : 'directory'); setError(null);
    try {
      const items = home ? await request<DirectoryListing[]>(api + '/home', {}) :
        await request<DirectoryListing[]>(api, { path: directory });
      if (sequence !== openSequence.current) return;
      if (!items[0]) throw new Error(ui("没有收到目录清单，请重试。"));
      setSaved(items); choose(items[0].path, true);
    } catch (e) {
      if (sequence === openSequence.current) setError({ home, message: (e as Error).message });
    } finally {
      if (sequence === openSequence.current) setActivity(null);
    }
  }, [api, request, choose]);

  useEffect(() => {
    const sequence = ++openSequence.current;
    setLoading(true);
    request<DirectoryListing[]>(api).then(items => {
      if (sequence !== openSequence.current) return;
      setSaved(items); setLoading(false);
      if (initialPath) {
        setPath(initialPath); setSelected(''); setSwitching(true);
        if (items.some(item => item.path === initialPath)) choose(initialPath);
        else void fetchDirectory(initialPath);
      } else if (items.length) {
        const lastPath = readSelection().paths?.[host];
        const next = items.find(item => item.path === lastPath) ?? items[0];
        setSelected(next.path); setPath(next.path);
      } else if (remote) {
        void fetchDirectory();
      }
    }).catch(e => {
      if (sequence === openSequence.current) { setLoading(false); setError({ message: e.message }); }
    });
    return () => { openSequence.current++; };
  }, [api, host, remote, request, fetchDirectory, initialPath, choose]);

  function editPath(directory: string) {
    openSequence.current++; setActivity(null); setError(null); setPath(directory);
  }
  async function openDirectory(directory: string) {
    if (saved.some(item => item.path === directory)) {
      openSequence.current++; setActivity(null); choose(directory);
    } else {
      setPath(directory);
      await fetchDirectory(directory);
    }
  }
  async function pickDirectory() {
    const sequence = ++openSequence.current;
    setActivity('picker'); setError(null);
    try {
      const directory = await picker?.postMessage({ action: 'choose-directory' });
      if (sequence === openSequence.current && directory) await openDirectory(directory);
    } catch {
      if (sequence === openSequence.current) setError({ message: ui("未能打开文件夹选择窗口，可以直接填写目录路径。") });
    } finally {
      if (sequence === openSequence.current) setActivity(null);
    }
  }

  const listing = saved.find(item => item.path === selected);
  const waitingForInput = loading || activity === 'directory' || activity === 'picker';
  const directoryFields = <>
    <label>{ui("已保存的目录")}<select aria-label={ui("已保存的目录")} disabled={waitingForInput} value={selected} onChange={e => {
      openSequence.current++; setActivity(null); choose(e.target.value);
    }}>
      <option value="">{ui("输入其他目录")}</option>
      {saved.map(item => <option key={item.path} value={item.path}>{item.path}</option>)}
    </select></label>
    <form onSubmit={e => { e.preventDefault(); void openDirectory(path); }}>
      <label>{ui("目录路径")}<input value={path} required placeholder={remote ? ui("/work/…/计算目录") : ui("/Users/…/计算目录")}
        disabled={waitingForInput} onChange={e => editPath(e.target.value)} /></label>
      {!remote && picker && <button type="button" className="button secondary" disabled={waitingForInput} onClick={() => void pickDirectory()}><FolderOpen size={14}/>{ui("选择文件夹…")}</button>}
      <button className="button secondary" disabled={waitingForInput || !path.startsWith('/')}><RefreshCw size={14}/>{activity === 'directory' ? ui("读取中…") : ui("读取文件夹")}</button>
    </form>
  </>;
  const feedback = <>
    {loading && <p role="status">{ui("正在加载已保存的目录…")}</p>}
    {activity === 'home' && <p role="status">{ui("正在读取")} {hostLabel(host)} {ui("的主目录…")}</p>}
    {error && <p role="alert" className="notice amber">{error.message}</p>}
  </>;
  const navigation = remote && <div className="folder-tree-navigation">
    {feedback}
    <div className="folder-home-actions">
      <button type="button" className="button secondary small-button" disabled={waitingForInput || activity === 'home'} onClick={() => void fetchDirectory()}>
        <FolderOpen size={14}/>{error?.home ? ui("重试读取主目录") : ui("打开主目录")}</button>
      {error?.home && <button type="button" className="text-button" onClick={onHosts}>{ui("前往超算资源")}</button>}
    </div>
    <details className="folder-directory-switcher" open={switching} onToggle={e => setSwitching(e.currentTarget.open)}>
      <summary>{ui("切换目录")}</summary>{directoryFields}
    </details>
  </div>;

  return <>
    {!remote && <section className="connection-card storage-card"><div><h2>{ui("读取文件夹")}</h2>{directoryFields}{feedback}</div></section>}
    {listing ? <FolderTreePanel key={listing.path} host={host} root={listing} registered={saved} api={api} request={request}
      selection={selection} assistant={assistant} onPlan={onPlan} onNavigate={openDirectory} controls={navigation}/>
    : remote ? <section className="connection-card storage-card folder-tree-panel" aria-label={ui("文件树")}>
      <div className="folder-tree-heading"><h2><FolderTree size={19} aria-hidden="true"/>{ui("文件树")}</h2></div>
      {navigation}
    </section> : !loading && <p className="muted">{ui("选择文件夹，或输入完整路径后按回车，即可生成文件树。")}</p>}
  </>;
}
