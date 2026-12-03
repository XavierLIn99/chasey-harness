import { ui } from './interface-language';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Copy, Download, FolderTree } from 'lucide-react';
import { DirectoryTreeView } from './DirectoryTreeView';
import { FolderTools, type FolderAssistant } from './FolderTools';
import { directoryTree, type DirectoryListing } from './storage';
import './folder-tree-panel.css';

type Request = <T>(path: string, body?: unknown) => Promise<T>;
interface Props {
  host: string;
  root: DirectoryListing;
  registered: DirectoryListing[];
  api: string;
  request: Request;
  selection: { revision: number; fresh: boolean };
  assistant: FolderAssistant;
  onPlan: () => void;
  onNavigate: (path: string) => Promise<void>;
  controls?: ReactNode;
}
const kindLabels = { directory: ui("文件夹"), file: ui("文件"), link: ui("软链接"), other: ui("其他") };
const time = (value: string | number) => new Date(value).toLocaleString();
const childPath = (parent: string, name: string) => parent.replace(/\/$/, '') + '/' + name;

export function FolderTreePanel({ host, root, registered, api, request, selection, assistant, onPlan, onNavigate, controls }: Props) {
  const [index, setIndex] = useState(() => new Map([[root.path, root]]));
  const [checking, setChecking] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [message, setMessage] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  const [copyFallback, setCopyFallback] = useState(false);
  const [batchActive, setBatchActive] = useState(false);
  const epoch = useRef(0);
  const pending = useRef(new Map<string, Promise<DirectoryListing>>());
  const endpoint = api + '/branches';

  const merge = useCallback((entries: DirectoryListing[]) => {
    setIndex(previous => {
      const next = new Map(previous);
      for (const entry of entries) {
        const cached = next.get(entry.path);
        if (!cached || cached.savedAt <= entry.savedAt) next.set(entry.path, entry);
      }
      return next;
    });
  }, []);

  const read = useCallback((path: string): Promise<DirectoryListing> => {
    const existing = pending.current.get(path);
    if (existing) return existing;
    const started = epoch.current;
    const result = request<DirectoryListing>(endpoint, { root: root.path, path })
      .then(item => {
        if (epoch.current === started) merge([item]);
        return item;
      }).finally(() => {
        if (epoch.current !== started) return;
        pending.current.delete(path);
        setPendingCount(pending.current.size);
      });
    pending.current.set(path, result);
    setPendingCount(pending.current.size);
    return result;
  }, [endpoint, root.path, request, merge]);

  useEffect(() => {
    const started = ++epoch.current;
    pending.current.clear();
    setPendingCount(0); setBatchActive(false); setChecking(true); setMessage('');
    async function load() {
      try {
        const cached = await request<DirectoryListing[]>(endpoint + '?root=' + encodeURIComponent(root.path));
        if (started !== epoch.current) return;
        merge(cached);
        const current = selection.fresh ? root : await read(root.path);
        if (started !== epoch.current || current.path === '/') return;
        // Read a small first layer automatically. Further branches are opened on demand.
        const children = current.entries.filter(entry => entry.kind === 'directory' && !entry.name.startsWith('.')).slice(0, 3);
        let unavailable = 0;
        for (const entry of children) {
          if (started !== epoch.current) return;
          try { await read(childPath(current.path, entry.name)); }
          catch { unavailable++; }
        }
        if (started === epoch.current && unavailable) setMessage(ui("部分子目录未能更新，展开对应目录可重试。"));
      } catch (error) {
        if (started === epoch.current) setMessage(ui("文件树未能更新，当前显示上次保存的目录。") + (error as Error).message);
      } finally {
        if (started === epoch.current) setChecking(false);
      }
    }
    void load();
    return () => { epoch.current++; };
  }, [root, selection, endpoint, request, read, merge]);

  const listing = index.get(root.path) ?? root;
  const snapshots = useMemo(() => [...index.values()], [index]);
  const initialExpandedPaths = useMemo(() => {
    if (listing.path === '/' || listing.entries.length > 40) return [];
    return listing.entries.filter(e => e.kind === 'directory' && !e.name.startsWith('.')).slice(0, 3)
      .map(e => childPath(listing.path, e.name)).filter(path => {
        const child = index.get(path);
        return child && child.entries.length > 0 && child.entries.length <= 12;
      });
  }, [listing, index]);
  const readBranch = useCallback(async (path: string) => { await read(path); }, [read]);
  const unread = listing.entries.filter(e => e.kind === 'directory').map(e => childPath(listing.path, e.name)).filter(path => !index.has(path));
  const reading = checking || batchActive || pendingCount > 0;
  const tree = useMemo(() => directoryTree(listing, snapshots), [listing, snapshots]);

  async function readNextBatch() {
    const started = epoch.current;
    let missed = 0;
    setBatchActive(true); setMessage('');
    try {
      for (const path of unread.slice(0, 8)) {
        if (started !== epoch.current) return;
        try { await read(path); }
        catch { missed++; }
      }
    } finally {
      if (started === epoch.current) {
        setBatchActive(false);
        if (missed) setMessage(ui("部分子目录未能读取，展开对应目录可重试。"));
      }
    }
  }
  return <>
    <section className="connection-card storage-card folder-tree-panel" aria-label={ui("文件目录浏览")}>
      <div className="folder-tree-heading"><h2><FolderTree size={19} aria-hidden="true"/>{ui("文件树")}</h2>
        {listing.path !== '/' && <button type="button" className="button secondary small-button" onClick={() => void onNavigate(listing.path.slice(0, listing.path.lastIndexOf('/')) || '/')}><ArrowUp size={13}/>{ui("上一级")}</button>}
      </div>
      {controls}
      <p role="status" className="folder-tree-status">{reading ? ui("正在读取目录…") : ui("根目录上次读取 ") + time(listing.savedAt)}</p>
      {message && <p role="status" className="notice amber">{message}</p>}
      <DirectoryTreeView root={listing} snapshots={snapshots} readBranch={readBranch} initialExpandedPaths={initialExpandedPaths} refreshKey={selection.revision}/>
      <div className="ssh-actions">
        <a className="button secondary" download href={'/api/' + api + '/tree?path=' + encodeURIComponent(root.path)}><Download size={14}/>{ui("导出 TXT")}</a>
        <button type="button" className="button secondary" onClick={async () => {
          try { await navigator.clipboard.writeText(tree); setCopyFallback(false); setCopyMessage('目录树已复制。'); }
          catch { setCopyFallback(true); setCopyMessage('可从下方复制目录树。'); }
        }}><Copy size={14}/>{ui("复制目录树")}</button>
        {!!unread.length && <button type="button" className="button secondary" disabled={reading} onClick={() => void readNextBatch()}>{ui("补读子目录（")}{Math.min(unread.length, 8)} {ui("个）")}</button>}
      </div>
      {copyMessage && <p role="status">{copyMessage}</p>}
      {copyFallback && <textarea readOnly aria-label={ui("目录树文本")} value={tree} onFocus={e => e.target.select()}/>}
      <details className="folder-entry-details"><summary>{ui("文件清单明细（")}{listing.entries.length} {ui("项")}{listing.truncated ? ui("，仅显示部分") : ''}）</summary>
        <div className="storage-list"><table><thead><tr><th>{ui("名称")}</th><th>{ui("类型")}</th><th>{ui("字节")}</th><th>{ui("修改时间")}</th></tr></thead>
          <tbody>{listing.entries.map(entry => <tr key={entry.name}><td>{entry.kind === 'directory'
            ? <button className="text-button" onClick={() => void onNavigate(childPath(listing.path, entry.name))}>{entry.name} →</button>
            : entry.name}</td><td>{kindLabels[entry.kind]}</td><td>{entry.kind === 'file' ? entry.bytes.toLocaleString() : '—'}</td><td>{time(entry.modified * 1000)}</td></tr>)}</tbody>
        </table></div>
      </details>
    </section>
    <FolderTools key={JSON.stringify([listing.path, assistant.id, assistant.name])} host={host} api={api} request={request} assistant={assistant} listing={listing} saved={registered} tree={tree} reading={reading} onPlan={onPlan}/>
  </>;
}
