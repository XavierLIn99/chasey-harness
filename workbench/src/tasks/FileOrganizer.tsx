import { ui } from './interface-language';
import { useEffect, useState } from 'react';
import { actionLabel, refKey, refLabel, type FileAction, type FolderIndex, type FolderRef, type PlanPreview, type PlanReceipt } from './file-plan';

type Request = <T>(path: string, body?: unknown) => Promise<T>;
const draftKey = 'chasey.file-plan.v1';
export function readFileDraft(): FileAction[] {
  try {
    const value = JSON.parse(localStorage.getItem(draftKey) || '[]');
    return Array.isArray(value) ? value.filter(a => a && Object.hasOwn(actionLabel, a.kind) && typeof a.from?.path === 'string' && typeof a.name === 'string') : [];
  } catch { return []; }
}
export function saveFileDraft(actions: FileAction[]) { localStorage.setItem(draftKey, JSON.stringify(actions)); }
function filePath(ref: FolderRef, name: string) { return refLabel(ref).replace(/\/$/, '') + '/' + name; }
function ActionSummary({ action }: {action: FileAction}) {
  return <><strong>{actionLabel[action.kind]}</strong> {filePath(action.from, action.name)}
    {action.kind !== 'delete' && action.to && <> → {filePath(action.to, action.targetName || action.name)}</>}</>;
}
export function FileOrganizer({ request, initial, open }: {request: Request; initial: FolderRef; open: (ref: FolderRef) => void}) {
  const [index, setIndex] = useState<FolderIndex>({ locations: [], groups: [] });
  const [needle, setNeedle] = useState('');
  const [history, setHistory] = useState<PlanReceipt[]>([]);
  const [actions, setActions] = useState(readFileDraft);
  const [first, setFirst] = useState(''), [second, setSecond] = useState('');
  const [area, setArea] = useState<'index' | 'plan'>('plan');
  const [busy, setBusy] = useState(''), [message, setMessage] = useState(''), [error, setError] = useState('');
  const [preview, setPreview] = useState<PlanPreview | null>(null), [receipt, setReceipt] = useState<PlanReceipt | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    async function load() {
      const [data, last] = await Promise.all([request<FolderIndex>('file-index'), request<PlanReceipt[]>('file-plan/history')]);
      if (active) { setIndex(data); setReceipt(last[0] ?? null); setHistory(last.slice(1)); }
    }
    load().catch(e => { if (active) setError(e.message); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [request]);
  useEffect(() => {
    if (receipt?.state !== 'running') return;
    let active = true;
    const timer = setInterval(() => { request<PlanReceipt>('file-plan/last').then(v => { if (active) setReceipt(v); }).catch(() => {}); }, 1500);
    return () => { active = false; clearInterval(timer); };
  }, [receipt?.state, request]);

  const resolve = (key: string) => {
    const found = index.locations.find(l => refKey(l) === key);
    return found ? { host: found.host, path: found.path } : undefined;
  };
  const primary = resolve(refKey(initial)) ?? (index.locations.length ? resolve(refKey(index.locations[0])) : undefined);
  const indexedKeys = new Set(index.locations.map(refKey));
  const visibleGroups = index.groups.map(g => g.members.filter(m => indexedKeys.has(refKey(m)))).filter(members => members.length > 1);
  const groupedKeys = new Set(visibleGroups.flat().map(refKey));
  const folders = [...visibleGroups, ...index.locations.filter(l => !groupedKeys.has(refKey(l))).map(l => [l])];
  const routeOption = (r: FolderRef) => <option key={refKey(r)} value={refKey(r)}>{refLabel(r)}</option>;
  const query = needle.trim().toLocaleLowerCase();
  const hits = query ? folders.flatMap(members => {
    const copies = index.locations.filter(l => members.some(m => refKey(m) === refKey(l))).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    const newest = copies[0];
    return newest ? newest.files.filter(name => name.toLocaleLowerCase().includes(query)).map(name => ({ ref: { host:newest.host, path:newest.path }, name, members })) : [];
  }) : [];
  function addSource(from: FolderRef, name: string) {
    change([...actions, { kind:'copy', from, name }]);
  }
  const options = folders.map(members => members.length === 1 ? routeOption(members[0]) :
    <optgroup key={refKey(members[0])} label={ui("共享 · ") + members.map(m => m.host).join(' / ')}>{members.map(routeOption)}</optgroup>);
  function change(next: FileAction[]) {
    setArea('plan'); setActions(next); setPreview(null); setMessage(''); setError('');
    try { saveFileDraft(next); } catch { setError(ui("当前草稿无法保存到本机。")); }
  }
  function patch(i: number, values: Partial<FileAction>) { change(actions.map((a, j) => j === i ? { ...a, ...values } : a)); }
  async function run(label: string, work: () => Promise<void>, section: 'index' | 'plan' = 'plan') {
    setArea(section); setBusy(label); setError(''); setMessage('');
    try { await work(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(''); }
  }
  const locked = !!busy || receipt?.state === 'running';
  return <fieldset className="organizer" disabled={locked || loading}>
    <section className="connection-card file-panel"><h2>{ui("共享目录索引")}</h2>
      {loading ? <p>{ui("正在读取索引…")}</p> : !folders.length ? <p>{ui("先在「目录清单」读取一个文件夹。跨主机整理时，请也读取目标目录。")}</p> :
        <details><summary>{folders.length} {ui("个目录 ·")} {index.locations.length} {ui("个访问入口")}</summary><ul className="index-rows">{folders.map(members =>
          <li key={refKey(members[0])}>{members.length > 1 ? <details><summary>{members[0].path} · {members.map(m => m.host).join(' / ')}</summary>
            {members.map(m => <button className="text-button" key={refKey(m)} onClick={() => open(m)}>{refLabel(m)} →</button>)}
            <button className="text-button" onClick={() => void run('正在解除合并', async () => { setIndex(await request('file-index/ungroup', { member: members[0] })); setPreview(null); }, 'index')}>{ui("解除合并")}</button>
          </details> : <button className="text-button" onClick={() => open(members[0])}>{refLabel(members[0])} →</button>}</li>
        )}</ul></details>}
      {folders.length > 0 && <label className="index-search">{ui("按文件名查位置")}<input type="search" value={needle} onChange={e => setNeedle(e.target.value)} placeholder={ui("例如 OUTCAR")}/></label>}
      {query && <><p>{ui("已保存清单中找到")} {hits.length} {ui("项")}{hits.length > 50 && ui("，显示前 50 项")}。</p><ul className="index-rows">{hits.slice(0, 50).map(hit =>
        <li key={JSON.stringify([refKey(hit.ref), hit.name])}><strong>{hit.name}</strong><small>{refLabel(hit.ref)}{hit.members.length > 1 && ui(" · 共享入口 ") + hit.members.map(m => m.host).join(' / ')}</small>
          <button className="text-button" disabled={actions.length >= 100 || actions.some(a => refKey(a.from) === refKey(hit.ref) && a.name === hit.name)} onClick={() => addSource(hit.ref, hit.name)}>{ui("加入整理方案")}</button></li>)}</ul></>}
      <details><summary>{ui("核验两个目录是否共享")}</summary>
        <p>{ui("分别读取两台主机上的目录后，在这里选择入口。追追会在第一个目录写入随机临时标记，从另一入口读取，再清理标记。核验成功后合并索引。")}</p>
        <div className="plan-fields"><label>{ui("第一个入口")}<select aria-label={ui("第一个入口")} value={first} onChange={e => setFirst(e.target.value)}><option value="">{ui("选择目录")}</option>{options}</select></label>
          <label>{ui("第二个入口")}<select aria-label={ui("第二个入口")} value={second} onChange={e => setSecond(e.target.value)}><option value="">{ui("选择目录")}</option>{options}</select></label></div>
        <button className="button secondary" disabled={!first || !second || first === second} onClick={() => void run('正在核验目录', async () => {
          setIndex(await request('file-index/verify', { first: resolve(first), second: resolve(second) }));
          setPreview(null); setMessage(ui("核验成功，两个入口已合并，现在索引中只显示一个目录。"));
        }, 'index')}>{ui("核验并合并")}</button>
      </details>
      {area === 'index' && <>{busy && <p role="status">{busy}…</p>}{message && <p role="status">{message}</p>}{error && <p role="alert" className="notice amber">{error}</p>}</>}
    </section>
    <section className="connection-card file-panel"><h2>{ui("文件整理方案")}</h2>
      <p>{ui("从已读取的目录选择普通文件。可以跨主机复制或移动，也可以把文件移入源目录下的回收目录。草稿保存在本机。")}</p>
      {actions.map((a, i) => {
        const files = index.locations.find(l => refKey(l) === refKey(a.from))?.files ?? [];
        return <div className="plan-row" key={i}><div className="plan-row-heading"><strong>{ui("第")} {i + 1} {ui("项")}</strong><button className="text-button" onClick={() => change(actions.filter((_, j) => i !== j))}>{ui("移出方案")}</button></div>
          <div className="plan-fields"><label>{ui("来源目录")}<select aria-label={ui("来源目录")} value={refKey(a.from)} onChange={e => patch(i, { from: resolve(e.target.value)!, name: '' })}>
            {!indexedKeys.has(refKey(a.from)) && <option disabled value={refKey(a.from)}>{refLabel(a.from)}{ui("（请重新读取）")}</option>}{options}</select></label>
            <label>{ui("源文件")}<select aria-label={ui("源文件")} value={a.name} onChange={e => patch(i, { name: e.target.value })}><option value="">{ui("选择文件")}</option>
              {a.name && !files.includes(a.name) && <option value={a.name}>{a.name}{ui("（请刷新清单）")}</option>}
              {files.map(f => <option key={f} value={f}>{f}</option>)}</select></label>
            <label>{ui("操作")}<select aria-label={ui("操作")} value={a.kind} onChange={e => patch(i, { kind: e.target.value as FileAction['kind'] })}>
              <option value="copy">{ui("复制")}</option><option value="move">{ui("移动")}</option><option value="delete">{ui("删除（可找回）")}</option></select></label>
            {a.kind !== 'delete' && <><label>{ui("目标目录")}<select aria-label={ui("目标目录")} value={a.to ? refKey(a.to) : ''} onChange={e => patch(i, { to: resolve(e.target.value) })}><option value="">{ui("选择目标目录")}</option>
              {a.to && !indexedKeys.has(refKey(a.to)) && <option disabled value={refKey(a.to)}>{refLabel(a.to)}{ui("（请重新读取）")}</option>}{options}</select></label>
              <label>{ui("目标文件名")}<input aria-label={ui("目标文件名")} value={a.targetName || ''} placeholder={a.name || ui("沿用原名")} onChange={e => patch(i, { targetName: e.target.value || undefined })}/></label></>}
          </div></div>;
      })}
      <div className="ssh-actions"><button className="button secondary" disabled={!primary || actions.length >= 100} onClick={() => { if (primary) change([...actions, { kind: 'copy', from: primary, name: '' }]); }}>{ui("添加文件")}</button>
        <button className="button lavender" disabled={!actions.length || actions.some(a => !a.name || (a.kind !== 'delete' && !a.to))} onClick={() => void run('正在核对文件并计算校验值', async () => {
          setPreview(null);
          setPreview(await request('file-plan/preview', { actions: actions.map(a => a.kind === 'delete' ? { kind: a.kind, name: a.name, from: a.from } : a) }));
        })}>{ui("预览方案")}</button></div>
      {preview && <div className="plan-review"><h3>{ui("执行前预览")}</h3>
        <p>{preview.rows.length} {ui("项操作，其中删除")} {preview.rows.filter(r => r.action.kind === 'delete').length} {ui("项。目标已存在时会停止。")}</p>
        <ol>{preview.rows.map((r, i) => <li key={i}><ActionSummary action={r.action}/><small>{r.bytes.toLocaleString()} {ui("字节")}</small>
          {r.recovery && <small>{ui("原件回收位置")} {filePath(r.action.from, r.recovery + '/' + r.action.name)}</small>}</li>)}</ol>
        <button className="button primary" onClick={() => void run('正在执行，请保持追追及超算连接开启', async () => {
          const result = await request<PlanReceipt>('file-plan/execute', { token: preview.token });
          if (receipt && receipt.token !== result.token) setHistory(old => [receipt, ...old.filter(r => r.token !== receipt.token)]);
          setReceipt(result); setPreview(null);
          if (result.state === 'completed') change([]);
          setIndex(await request<FolderIndex>('file-index'));
        })}>{ui("确认执行这")} {preview.rows.length} {ui("项")}</button></div>}
      {area === 'plan' && <>{busy && <p role="status">{busy}…</p>}{message && <p role="status">{message}</p>}{error && <p role="alert" className="notice amber">{error}</p>}</>}
    </section>
    {receipt && <section className="connection-card file-panel"><h2>{ui("最近一次执行")}</h2>
      <p>{{ completed: '方案已执行完成。', failed: '已停止。请按下方记录检查每一项。', interrupted: '上次执行中断，请核对文件后再建新方案。', running: '正在执行…' }[receipt.state]} {receipt.indexNote}</p>
      <ol>{receipt.actions.map((a, i) => <li key={i}><ActionSummary action={a}/><small>{receipt.lines[i]}</small></li>)}</ol></section>}
    {history.length > 0 && <section className="connection-card file-panel"><details><summary>{ui("历史调度记录（")}{history.length}）</summary>
      {history.map(r => <details key={r.token}><summary>{r.startedAt ? new Date(r.startedAt).toLocaleString() : ui("上次调度")} · {r.actions.length} {ui("项 ·")} {r.state === 'completed' ? ui("已完成") : ui("需核对")}</summary>
        <ol>{r.actions.map((a, i) => <li key={i}><ActionSummary action={a}/><small>{r.lines[i]}</small></li>)}</ol></details>)}
    </details></section>}
  </fieldset>;
}
