import { ui } from './interface-language';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Moon } from 'lucide-react';
import { z } from 'zod';
import type { WorkflowRequest } from './WorkflowSources';
import type { DreamState } from './workflow-dreams';
import type { WorkflowEntry } from './workflow-library';

const endpoint = 'v1/workflows/dreaming';
const count = z.number().int().nonnegative();
const timestamp = z.string().datetime();
const reportSchema = z.object({
  finishedAt: timestamp, scanned: count, partial: count, created: count,
  entryIds: z.array(z.string().min(1)), unchanged: z.boolean(),
});
const statusSchema = z.object({
  enabled: z.boolean(), running: z.boolean(), nextRunAt: timestamp.nullable(),
  lastRun: reportSchema.nullable(), error: z.string().nullable(), recentEntryIds: z.array(z.string().min(1)).optional(),
});
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

interface Props {
  request: WorkflowRequest;
  entries?: WorkflowEntry[];
  libraryError: string;
  reloadLibrary: () => void;
  openEntry: (id: string) => void;
  close: () => void;
}

export function WorkflowDreams({ request, entries, libraryError, reloadLibrary, openEntry, close }: Props) {
  const [state, setState] = useState<DreamState>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);
  const changing = useRef(false);
  const lastLoadedReport = useRef('');

  const sync = useCallback(async (action?: 'run' | 'settings', body?: { enabled: boolean }) => {
    if (changing.current) return;
    const current = ++sequence.current;
    if (action) { changing.current = true; setPending(true); }
    try {
      const result = action ? await request(endpoint + '/' + action, body ?? {}) : await request(endpoint);
      if (current !== sequence.current) return;
      const parsed = statusSchema.safeParse(result);
      if (!parsed.success) throw new Error(ui("收到的复盘状态不完整，请重新读取。"));
      setState(parsed.data);
      setError('');
    } catch (cause) {
      if (current === sequence.current) setError(cause instanceof Error ? cause.message : ui("暂时无法连接本机追追。"));
    } finally {
      if (current === sequence.current) { changing.current = false; setPending(false); }
    }
  }, [request]);

  useEffect(() => {
    void sync();
    return () => { sequence.current++; changing.current = false; };
  }, [sync]);

  useEffect(() => {
    if (!state || pending || error || (!state.running && !state.enabled)) return;
    const timer = window.setTimeout(() => { void sync(); }, state.running ? 2000 : 30000);
    return () => window.clearTimeout(timer);
  }, [state, pending, error, sync]);

  const report = state?.lastRun;
  const entryCount = report?.entryIds.length || state?.recentEntryIds?.length || 0;
  useEffect(() => {
    if (entryCount && report && lastLoadedReport.current !== report.finishedAt) {
      lastLoadedReport.current = report.finishedAt;
      reloadLibrary();
    }
  }, [entryCount, reloadLibrary, report]);

  const blocked = !state || !!error || pending;
  const titles = new Map(entries?.map(entry => [entry.id, entry.versions.at(-1)?.title]));
  const ids = report?.entryIds.length ? report.entryIds : state?.recentEntryIds ?? [];
  const missingTitles = ids.some(id => !titles.get(id));
  return <>
    <button type="button" className="text-button" onClick={close}><ArrowLeft size={15}/>{ui("返回流程库")}</button>
    <header className="wf-heading">
      <h1>{ui("睡眠复盘")}</h1>
      <button type="button" className="button primary" disabled={blocked || state?.running}
        onClick={() => void sync('run')}><Moon size={16}/>{state?.running ? ui("正在复盘…") : ui("立即复盘")}</button>
    </header>
    <p className="wf-muted">{ui("按本机规则回顾已导入的 Codex 和 OpenClaw 对话，把多次出现的计算做法整理成草稿。打开草稿可核对原文，再决定是否标记为已复核。")}</p>
    {error && <p className="notice amber" role="alert">{error} <button type="button" className="text-button" onClick={() => void sync()}>{ui("重新读取状态")}</button></p>}
    {!state && !error && <p role="status">{ui("正在读取复盘状态…")}</p>}
    {state && <>
      <section className="wf-card wf-dream-schedule" aria-label={ui("复盘设置")}>
        <label><input type="checkbox" checked={state.enabled} disabled={blocked}
          onChange={event => void sync('settings', { enabled: event.currentTarget.checked })}/>{ui("每日自动复盘")}</label>
        <p className="wf-muted">{error ? ui("上面显示的是最近读取的设置，重新连接后可更改。") : state.enabled
          ? ui("追追后台运行时，每天回顾一次。") : ui("目前按需复盘，点击「立即复盘」开始。")}
          {!error && state.enabled && state.nextRunAt && <> {ui("下次预计")} <time dateTime={state.nextRunAt}>{dateFormat.format(new Date(state.nextRunAt))}</time>。</>}</p>
      </section>
      <section className="wf-card wf-dream-report" aria-labelledby="wf-dream-result">
        <div className="wf-heading"><h2 id="wf-dream-result">{ui("最近一次复盘")}</h2>
          {report && <time className="wf-muted" dateTime={report.finishedAt}>{dateFormat.format(new Date(report.finishedAt))}</time>}</div>
        {state.running && <p role="status">{ui("正在后台读取已导入的对话，可以离开此页面。")}</p>}
        {state.error && <p className="notice amber" role="alert">{state.error}</p>}
        {!report && !state.running && !state.error && <p className="wf-muted">{ui("首次复盘后，这里会列出结果和草稿。")}</p>}
        {report && <>
          <p role="status">{report.unchanged ? ui("已导入的备份没有变化，本次跳过扫描。")
            : report.scanned === 0 ? ui("尚无可复盘的备份。可在「聊天备份」中导入对话。")
              : ui("检查了 {0} 个对话，新增 {1} 份草稿。", [report.scanned, report.created])}</p>
          {report.partial > 0 && <p className="wf-muted">{ui("其中")} {report.partial} {ui("个对话未完整读取，本次结果只涵盖已读取的内容。")}</p>}
          {ids.length > 0 && <>
            <h3>{report.entryIds.length ? ui("查看草稿与依据") : ui("上次生成的条目")}</h3>
            <ul className="wf-dream-links">{ids.filter(id => titles.get(id)).map(id =>
              <li key={id}><button type="button" className="text-button" onClick={() => openEntry(id)}>{titles.get(id)}<ArrowRight size={14}/></button></li>)}</ul>
            {missingTitles && <p className="wf-muted" role="status">{libraryError || ui("正在匹配经验库条目。")}{' '}
              <button type="button" className="text-button" onClick={reloadLibrary}>{ui("刷新条目")}</button></p>}
          </>}
        </>}
      </section>
    </>}
  </>;
}
