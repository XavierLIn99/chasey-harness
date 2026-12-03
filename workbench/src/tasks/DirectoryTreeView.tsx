import { ui } from './interface-language';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, File, FileSymlink, Folder, FolderOpen, LoaderCircle } from 'lucide-react';
import type { DirectoryListing } from './storage';
import './directory-tree-view.css';

interface Props {
  root: DirectoryListing;
  snapshots: DirectoryListing[];
  readBranch: (path: string) => Promise<void>;
  refreshKey?: number;
  initialExpandedPaths?: string[];
}

// One shared promise per path avoids re-reading collapsed branches and duplicate requests in Strict Mode.
interface TreeState {
  snapshots: Map<string, DirectoryListing>;
  automatic: Set<string>;
  choices: Map<string, boolean>;
  choose: (path: string, open: boolean) => void;
  reads: Map<string, Promise<void>>;
  readBranch: (path: string) => Promise<void>;
}

const displayName = (name: string) => name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/gu,
  character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
const disclosureIcon = (open: boolean) => open ? <ChevronDown size={14} aria-hidden="true"/> : <ChevronRight size={14} aria-hidden="true"/>;
const folderIcon = (open: boolean) => open ? <FolderOpen size={16} aria-hidden="true"/> : <Folder size={16} aria-hidden="true"/>;

function DirectoryBranch({ path, name, tree }: { path: string; name: string; tree: TreeState }) {
  const listing = tree.snapshots.get(path);
  const chosen = tree.choices.get(path);
  const open = chosen ?? tree.automatic.has(path);
  const shouldRead = open && (chosen === true || !listing);
  const { reads, readBranch } = tree;
  const [attempt, setAttempt] = useState(0);
  const [feedback, setFeedback] = useState<{ state: 'idle' | 'loading' | 'ready' | 'failed'; error?: string }>({ state: 'idle' });
  useEffect(() => {
    if (!shouldRead) return;
    let current = true;
    let pending = reads.get(path);
    if (!pending) {
      pending = Promise.resolve().then(() => readBranch(path));
      reads.set(path, pending);
    }
    setFeedback({ state: 'loading' });
    pending.then(() => {
      if (current) setFeedback({ state: 'ready' });
    }, error => {
      if (current) setFeedback({ state: 'failed', error: error instanceof Error ? error.message : '未能读取这个目录。' });
    });
    return () => { current = false; };
  }, [shouldRead, reads, path, readBranch, attempt]);
  function retry() {
    reads.delete(path);
    setAttempt(value => value + 1);
  }
  const label = displayName(name);
  const error = feedback.error || (feedback.state === 'ready' && !listing ? '这份清单需要重新读取。' : '');
  function toggle() {
    if (!open && !listing && feedback.state === 'ready') reads.delete(path);
    tree.choose(path, !open);
  }
  return <li>
    <button type="button" className="file-tree-toggle" aria-label={(open ? ui("收起 ") : ui("展开 ")) + label}
      aria-expanded={open} title={displayName(path)} onClick={toggle}>
      {disclosureIcon(open)}{folderIcon(open)}<bdi>{label}</bdi>
    </button>
    {open && <div className="file-tree-children">
      {shouldRead && feedback.state === 'loading' && <div className="file-tree-note" role="status">
        <LoaderCircle size={13} className="spin" aria-hidden="true"/>{listing ? ui("正在更新…") : ui("正在读取…")}
      </div>}
      {shouldRead && error && <div className="file-tree-error">
        <span role="status">{error}{listing && ui(" 当前显示已保存的清单。")}</span>
        <button type="button" className="text-button" aria-label={ui("重试读取 ") + label} onClick={retry}>{ui("重试")}</button>
      </div>}
      {listing && <DirectoryContents listing={listing} tree={tree}/>}
    </div>}
  </li>;
}

function DirectoryContents({ listing, tree }: { listing: DirectoryListing; tree: TreeState }) {
  return <ul className="file-tree-list">
    {listing.entries.map(entry => {
      const path = (listing.path === '/' ? '' : listing.path) + '/' + entry.name;
      if (entry.kind === 'directory') return <DirectoryBranch key={path} path={path} name={entry.name} tree={tree}/>;
      const Icon = entry.kind === 'link' ? FileSymlink : File;
      return <li key={path} className="file-tree-leaf" title={displayName(path)}>
        <Icon size={15} aria-hidden="true"/><bdi>{displayName(entry.name)}</bdi>
        {entry.kind === 'link' && <small>{ui("软链接")}</small>}
        {entry.kind === 'other' && <small>{ui("其他")}</small>}
      </li>;
    })}
    {!listing.entries.length && !listing.truncated && <li className="file-tree-note">{ui("空目录")}</li>}
    {listing.truncated && <li className="file-tree-note">{ui("仅显示前")} {listing.entries.length} {ui("项")}</li>}
  </ul>;
}

export function DirectoryTreeView({ root, snapshots, readBranch, refreshKey = 0, initialExpandedPaths }: Props) {
  const [rootOpen, setRootOpen] = useState(true);
  const [choices, setChoices] = useState(() => new Map<string, boolean>());
  const index = useMemo(() => new Map(snapshots.map(listing => [listing.path, listing])), [snapshots]);
  const reads = useMemo(() => new Map<string, Promise<void>>(), [root.path, refreshKey]);
  const automatic = useMemo(() => new Set(initialExpandedPaths), [initialExpandedPaths]);
  const readRef = useRef(readBranch);
  useEffect(() => { readRef.current = readBranch; }, [readBranch]);
  const read = useMemo(() => (path: string) => readRef.current(path), []);
  const tree: TreeState = { snapshots: index, automatic, choices, reads, readBranch: read,
    choose: (path, open) => setChoices(previous => new Map(previous).set(path, open)) };
  return <section aria-label={ui("文件树")} className="file-tree-view">
    <button type="button" className="file-tree-toggle file-tree-root" aria-expanded={rootOpen}
      aria-label={rootOpen ? ui("收起根目录") : ui("展开根目录")} title={displayName(root.path)} onClick={() => setRootOpen(!rootOpen)}>
      {disclosureIcon(rootOpen)}{folderIcon(rootOpen)}<bdi>{displayName(root.path)}</bdi>
    </button>
    {rootOpen && <div className="file-tree-body"><DirectoryContents listing={root} tree={tree}/></div>}
  </section>;
}
