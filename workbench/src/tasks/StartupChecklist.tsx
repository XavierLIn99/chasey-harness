import { ui } from './interface-language';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, ClipboardList, FolderOpen, Server, Terminal, Wrench, X } from 'lucide-react';
import './startup-checklist.css';

type Request = <T>(path: string, body?: unknown) => Promise<T>;
type GuideSummary = { autoShow: boolean; checkCount: number; clusterCount: number };
export type SetupDestination = 'tools' | 'folder' | 'assistant' | 'clusters';

type Props = {
  request: Request;
  workspaceReady: boolean;
  manualOpenSignal: number;
  onNavigate: (destination: SetupDestination) => void;
  assistantStatus?: string;
};

export function StartupChecklist({ request, workspaceReady, manualOpenSignal, onNavigate, assistantStatus }: Props) {
  const [mode, setMode] = useState<'closed' | 'guide' | 'configuring'>('closed');
  const [visit, setVisit] = useState(0);
  const [summary, setSummary] = useState<GuideSummary | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const sequence = useRef(0);
  const savingRef = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!workspaceReady) return;
    const explicit = manualOpenSignal > 0 || visit > 0;
    const current = ++sequence.current;
    if (explicit) setMode('guide');
    setSummary(null);
    setError('');
    request<GuideSummary>('v1/setup-guide').then(data => {
      if (sequence.current !== current) return;
      setSummary(data);
      if (!explicit && data.autoShow && !document.querySelector('dialog[open], [aria-modal="true"]') &&
        !document.activeElement?.matches('input, textarea, select, [contenteditable="true"]')) setMode('guide');
    }).catch(() => {
      if (sequence.current === current && explicit) setError(ui("暂时无法读取配置清单。"));
    });
    return () => { sequence.current++; };
  }, [request, workspaceReady, manualOpenSignal, visit]);

  useEffect(() => {
    if (mode !== 'guide') return;
    const view = dialog.current;
    if (!view) return;
    const opener = document.activeElement;
    if (typeof view.showModal === 'function') {
      view.showModal();
      return () => { if (view.open) view.close(); };
    }
    // The earliest supported macOS WebViews do not provide the native dialog API.
    view.setAttribute('open', '');
    view.classList.add('setup-guide-fallback');
    view.querySelector('button')?.focus();
    function keydown(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); defer(); return; }
      if (event.key !== 'Tab') return;
      const buttons = view!.querySelectorAll('button:not(:disabled)');
      const first = buttons[0] as HTMLButtonElement | undefined;
      const last = buttons[buttons.length - 1] as HTMLButtonElement | undefined;
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
    view.addEventListener('keydown', keydown);
    return () => {
      view.removeEventListener('keydown', keydown);
      view.removeAttribute('open');
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [mode]);

  function defer() {
    if (savingRef.current) return;
    sequence.current++;
    setMode('closed');
  }

  async function finish(autoShow: boolean) {
    if (savingRef.current || !summary) return;
    if (summary.autoShow === autoShow) { defer(); return; }
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      await request<GuideSummary>('v1/setup-guide', { autoShow });
      setMode('closed');
    } catch {
      setError(ui("未能保存启动提醒，请重试。"));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  function configure(destination: SetupDestination) {
    sequence.current++;
    setMode('configuring');
    onNavigate(destination);
  }

  if (mode === 'closed') return null;
  if (mode === 'configuring') return <button className="button secondary setup-guide-return" type="button"
    onClick={() => setVisit(v => v + 1)}><ArrowLeft size={16} />{ui("返回配置检查单")}</button>;

  return <>{(typeof HTMLDialogElement === 'undefined' || !HTMLDialogElement.prototype.showModal) &&
    <div className="setup-guide-shade" aria-hidden="true" />}
    <dialog className="setup-guide" ref={dialog} aria-modal="true" aria-labelledby="setup-guide-title"
    onCancel={event => { event.preventDefault(); defer(); }}>
    <header className="setup-guide-heading">
      <div className="setup-guide-icon"><ClipboardList size={24} aria-hidden="true"/></div>
      <div><h2 id="setup-guide-title">{ui("基础配置检查单")}</h2>
        <p>{ui("画布已就绪。根据自己的工作选择工具、助手或超算。")}</p></div>
      <button type="button" className="icon-button" aria-label={ui("关闭检查单")} disabled={saving} onClick={defer}><X size={18}/></button>
    </header>
    {summary ? <ul className="setup-guide-items">
      <li><CheckCircle2 aria-hidden="true"/><div><strong>{ui("本机工作区")}</strong><span>{ui("已载入，可以创建任务")}</span></div></li>
      <li><Wrench aria-hidden="true"/><div><strong>{ui("个人工具清单")}</strong><span>{summary.checkCount ? ui("已选择 ") + summary.checkCount + ui(" 项") : ui("尚未选择检查项")}</span></div>
        <button className="text-button" type="button" disabled={saving} onClick={() => configure('tools')}>{ui("选择检查项")}<ArrowRight size={14}/></button></li>
      <li><FolderOpen aria-hidden="true"/><div><strong>{ui("项目文件夹")}</strong><span>{ui("创建 Python 环境或放置 Mac 应用")}</span></div>
        <button className="text-button" type="button" disabled={saving} onClick={() => configure('folder')}>{ui("配置到文件夹")}<ArrowRight size={14}/></button></li>
      <li><Terminal aria-hidden="true"/><div><strong>{ui("本机助手")}</strong><span>{assistantStatus || ui("按需连接 Codex 或其他助手")}</span></div>
        <button className="text-button" type="button" disabled={saving} onClick={() => configure('assistant')}>{ui("设置助手")}<ArrowRight size={14}/></button></li>
      <li><Server aria-hidden="true"/><div><strong>{ui("超算资源")}</strong><span>{summary.clusterCount ? ui("已登记 ") + summary.clusterCount + ui(" 台主机") : ui("尚未登记主机")}</span></div>
        <button className="text-button" type="button" disabled={saving} onClick={() => configure('clusters')}>{summary.clusterCount ? ui("查看超算") : ui("添加超算")}<ArrowRight size={14}/></button></li>
    </ul> : !error && <p role="status">{ui("正在读取配置…")}</p>}
    {error && <p role="alert" className="setup-guide-error">{error} {!summary && <button className="text-button" type="button" onClick={() => setVisit(v => v + 1)}>{ui("重试")}</button>}</p>}
    <footer className="setup-guide-footer">
      <p>{summary?.autoShow && ui("选择「直接进入追追」，以后启动时将跳过检查单。")}{ui("随时可点窗口右上角的「配置检查单」重新打开。")}</p>
      <div>
        {summary?.autoShow === false
          ? <button className="button secondary" type="button" disabled={saving} onClick={() => void finish(true)}>{ui("下次启动时提醒")}</button>
          : <button className="button secondary" type="button" disabled={saving} onClick={defer}>{ui("稍后提醒")}</button>}
        <button className="button primary" type="button" disabled={saving || !summary} onClick={() => void finish(false)}>{saving ? ui("正在保存…") : ui("直接进入追追")}</button>
      </div>
    </footer>
  </dialog></>;
}
