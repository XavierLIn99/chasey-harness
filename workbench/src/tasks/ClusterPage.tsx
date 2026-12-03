import { ui } from './interface-language';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Server, RefreshCw, Pin, X, LogIn } from 'lucide-react';
import { clusterLabel, pinnedFirst, type SshHostList, evaluateMatch, isFresh, type ClusterId, type ClusterRow, type ComputeNeed } from './clusters';
import { SshSetupGuide } from './SshSetupGuide';
import { ClusterReadings } from './ClusterReadings';
import { JobTracking, type SaveJobLink } from './JobTracking';
import { isKeepMinutes, keepDurations, refreshIntervals, type KeepMinutes, type MonitorSnapshot } from './clusters';
import { ClusterChart, groupClusters, type ChartGroupId } from './ClusterChart';
import { jobRefKey, type JobRef, type Task, type Workspace } from './types';

interface Props {
  tasks: Task[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onNeed: (id: string, need: ComputeNeed) => void;
  busy: boolean;
  trackingHost?: string;
  trackingProject?: string;
  trackingJob?: JobRef;
  focusHost?: string;
  workspace: Workspace;
  linkJob: SaveJobLink;
  refreshWorkspace: () => Promise<void>;
  onTrack: (id: string) => void;
  request: <T>(path: string, body?: unknown) => Promise<T>;
}

const durationLabels: Record<KeepMinutes, string> = { 0: ui("一直保持"), 30: ui("30 分钟"), 60: ui("1 小时"), 240: ui("4 小时") };

function keepStatus(row: ClusterRow) {
  if (!row.keepAlive) return '';
  if (row.paused) return '监测已暂停';
  if (row.login?.state === 'expired') return '已到期，可重新连入';
  if (row.login?.state === 'failed' && !row.holding) return '请重新连入';
  if (!row.holding) return '连入后保持';
  if (!row.keepUntil) return '持续保持中';
  return '保持至 ' + new Date(row.keepUntil).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });
}

export function ClusterPage({ tasks, selectedId, onSelect, onNeed, busy, request, trackingHost, trackingProject, trackingJob, focusHost, onTrack, workspace, linkJob, refreshWorkspace }: Props) {
  const [rows, setRows] = useState<ClusterRow[]>([]);
  const [openingLogin, setOpeningLogin] = useState<string[]>([]);
  const [checking, setChecking] = useState<ClusterId[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [config, setConfig] = useState<SshHostList | null>(null);
  const [choice, setChoice] = useState('');
  const [setupOpen, setSetupOpen] = useState(false);
  const readHosts = () => request<SshHostList>('clusters/ssh-config', {});
  const [lastRemoved, setLastRemoved] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const [minutes, setMinutes] = useState(5);
  const [supportsKeepDuration, setSupportsKeepDuration] = useState(false);
  const version = useRef(0);
  const focusedHost = useRef('');
  const [configError, setConfigError] = useState('');
  const available = (config?.aliases ?? []).filter(id => !rows.some(row => row.id.toLowerCase() === id.toLowerCase()));
  async function discover() {
    setChanging(true); setConfigError('');
    try {
      const result = await readHosts();
      setConfig(result); setChoice('');
    } catch (e) { setConfigError((e as Error).message); setConfig(null); }
    finally { setChanging(false); }
  }
  async function changeSelection(id: string, action: 'add' | 'remove' | 'pin' | 'unpin') {
    const updated = await request<ClusterRow[]>('clusters/selection', { id, action });
    version.current++;
    setRows(updated);
    if (action === 'remove') setLastRemoved(id);
    if (action === 'add') { setLastRemoved(null); setFilter(null); setChoice(''); }
  }
  async function edit(id: string, action: 'add' | 'remove' | 'pin' | 'unpin') {
    setChanging(true); setConfigError('');
    try { await changeSelection(id, action); } catch (e) { setConfigError((e as Error).message); }
    finally { setChanging(false); }
  }
  const [now, setNow] = useState(Date.now);
  const load = useCallback(async () => {
    const current = ++version.current;
    try {
      const snapshot = await request<MonitorSnapshot>('clusters/monitor');
      if (current === version.current) {
        setRows(snapshot.rows); setMinutes(snapshot.minutes); setSupportsKeepDuration(!!snapshot.supportsKeepDuration);
        setNow(Date.now()); setError('');
      }
    } catch (e) { if (current === version.current) setError((e as Error).message); }
    finally { if (current === version.current) setLoading(false); }
  }, [request]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 5000);
    const onVisible = () => { if (!document.hidden) void load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); version.current++; };
  }, [load]);
  async function configure(input: { id: string; paused: boolean } | { id: string; keepAlive: boolean; keepMinutes?: KeepMinutes } | { minutes: number }) {
    setChanging(true); setConfigError('');
    try { await request('clusters/monitor', input); await load(); }
    catch (e) { setConfigError((e as Error).message); }
    finally { setChanging(false); }
  }
  useEffect(() => {
    if (!focusHost || trackingHost !== undefined) { focusedHost.current = ''; return; }
    if (loading || focusedHost.current === focusHost) return;
    const element = document.getElementById('cluster-card-' + focusHost.toLowerCase());
    if (element) { element.focus(); focusedHost.current = focusHost; }
  }, [loading, rows, focusHost, trackingHost]);
  const task = tasks.find(t => t.id === selectedId);
  const need = task?.computeNeed ?? 'unset';
  const [filter, setFilter] = useState<ChartGroupId | null>(null);
  const groups = groupClusters(rows, need, now);
  const selectedGroup = groups.find(group => group.id === filter);
  const visibleRows = pinnedFirst(selectedGroup?.rows ?? rows);
  async function connect(id: ClusterId) {
    setOpeningLogin(ids => [...ids, id]); setConfigError('');
    try {
      await request('clusters/connect', { id });
      await load();
    } catch (e) { setConfigError((e as Error).message); }
    finally { setOpeningLogin(ids => ids.filter(other => other !== id)); }
  }
  async function check(id: ClusterId) {
    setChecking(ids => [...ids, id]); setError('');
    try {
      await request('clusters/check', { id });
      await load();
    } catch (e) {
      if ((e as Error).message !== '本次资源读取已取消。') setConfigError((e as Error).message);
    }
    finally { setChecking(ids => ids.filter(item => item !== id)); }
  }
  if (trackingHost !== undefined) return <div className="full-page cluster-page tracking-page">
    <h1>{ui("任务追踪")}</h1>
    <p className="muted">{ui("查看各台超算最近一次读取的个人作业。计算指标取自作业工作目录。")}</p>
    {(error || configError) && <p role="alert" className="notice amber">{error || configError}</p>}
    {loading ? <p role="status">{ui("正在读取作业…")}</p> : <JobTracking key={JSON.stringify([trackingHost,trackingProject,trackingJob && jobRefKey(trackingJob)])} initialHost={trackingHost} initialProject={trackingProject} initialJob={trackingJob} rows={rows}
      workspace={workspace} linkJob={linkJob} checkDraft={input => request('v1/tracking/check',input)} saveTracking={async (path,body)=>{await request('v1/tracking/'+path,body);await refreshWorkspace();}} checking={checking} check={check} />}
  </div>;
  return <div className="full-page cluster-page">
    <h1 id="cluster-setup-heading">{ui("超算资源")}</h1>
    <p className="muted">{ui("查看登录和队列状态，为具体任务筛选计算环境。检查结果在 15 分钟内有效。")}</p>
    {error && <div role="alert" className="notice amber">{error} <button className="text-button" onClick={() => void load()}>{ui("重新读取")}</button></div>}
    {configError && <p role="alert" className="notice amber">{configError}</p>}
    {loading ? <p role="status">{ui("正在读取超算列表…")}</p> : <>
      <section className="cluster-criteria cluster-import">
        <div className="cluster-import-heading"><h2>{ui("添加超算")}</h2>
          <div className="ssh-actions">
            <button className="button primary" aria-expanded={setupOpen} aria-controls="ssh-setup-panel" disabled={changing}
              onClick={() => { setSetupOpen(!setupOpen); setConfigError(''); }}>{setupOpen ? ui("收起配置引导") : ui("新手配置 SSH")}</button>
            <button className="button secondary" disabled={changing} onClick={() => { setSetupOpen(false); void discover(); }}>{config ? ui("重新读取配置") : ui("读取本机 SSH 配置")}</button>
          </div>
        </div>
        <div id="ssh-setup-panel" hidden={!setupOpen}><SshSetupGuide readHosts={readHosts}
          addHost={alias => changeSelection(alias, 'add')} showHost={alias => {
            setSetupOpen(false); setFilter(null);
            requestAnimationFrame(() => document.getElementById('cluster-card-' + alias.toLowerCase())?.focus());
          }} /></div>
        {!setupOpen && config && <>
          <p className="muted small">{ui("在 ~/.ssh/config 中读到")} {config.aliases.length} {ui("个主机别名。选择你用来计算的主机。")}{config.includes && ui("这里只列出主文件中直接声明的别名。")}</p>
          {available.length > 0 ? <div className="cluster-import-picker"><select aria-label={ui("SSH 主机别名")} value={choice} onChange={e => setChoice(e.target.value)}>
            <option value="">{ui("选择主机别名…")}</option>{available.map(name => <option key={name}>{name}</option>)}</select>
            <button className="button secondary" disabled={changing || !choice} onClick={() => void edit(choice, 'add')}>{ui("加入列表")}</button></div>
            : <p>{ui("没有可添加的主机别名。")}</p>}
        </>}
      </section>
      {lastRemoved && !rows.some(row => row.id === lastRemoved) && <div className="cluster-removal-notice">
        <span role="status">{ui("已移除")} {clusterLabel(lastRemoved)}</span>
        <button className="text-button" disabled={changing} onClick={() => void edit(lastRemoved, 'add')}>{ui("重新添加")}</button>
      </div>}
      {rows.length > 0 ? <>
      <section className="cluster-criteria cluster-panel">
        <div className="cluster-monitor-controls"><h2>{ui("任务与运行需求")}</h2>
          <label>{ui("自动刷新")}<select aria-label={ui("自动刷新间隔")} value={minutes} disabled={changing}
            onChange={e => void configure({ minutes: Number(e.target.value) })}>
            {refreshIntervals.map(n => <option value={n} key={n}>{n ? ui("每 ") + n + ui(" 分钟") : ui("仅手动")}</option>)}
          </select></label></div>
        <div className="cluster-inputs"><label>{ui("计算任务")}<select value={task?.id ?? ''} onChange={e => { setFilter(null); onSelect(e.target.value || null); }}>
          <option value="">{ui("选择任务…")}</option>{tasks.map(t => <option value={t.id} key={t.id}>{t.title}</option>)}
        </select></label>
        <label>{ui("运行需求")}<select disabled={!task || busy} value={need} onChange={e => { setFilter(null); if (task) onNeed(task.id, e.target.value as ComputeNeed); }}>
          <option value="unset">{ui("尚未指定")}</option><option value="direct">{ui("无队列主机")}</option><option value="batch">{ui("批处理队列")}</option><option value="vasp">{ui("批处理队列 + VASP")}</option>
        </select></label></div>
        <ClusterChart groups={groups} total={rows.length} taskMode={need !== 'unset'}
          filter={selectedGroup?.id ?? null} onFilter={setFilter} />
        {supportsKeepDuration && <details className="cluster-keep-help">
          <summary>{ui("保持连接与 Codex 权限")}</summary>
          <p>{ui("登录成功后开始计时。更改时长会从更改时重新计时，到期后追追停止保持连接。共享会话的空闲时长由本机 SSH 配置决定。")}</p>
          <p>{ui("选择「一直保持」后可以关掉页面。电脑需要保持唤醒、联网，追追后台也需要运行。断线或超算要求重新验证时，请点「连入主机」。")}</p>
          <p>{ui("追追和本机 Codex 使用同一份 ~/.ssh/config 和同一个主机别名。显示「可共同使用」时，先登录的一方已完成认证，另一方可以复用。Codex 执行 SSH 命令仍遵循它的权限设置。")}</p>
        </details>}
      </section>
      <section id="cluster-results" aria-labelledby="cluster-results-title">
        <div className="cluster-results-heading"><h2 id="cluster-results-title">
          {selectedGroup ? selectedGroup.label + ' · ' + visibleRows.length + ui(" 台") : ui("全部主机")}
        </h2>{selectedGroup && <button className="text-button" onClick={() => setFilter(null)}>{ui("显示全部主机")}</button>}</div>
        {visibleRows.length === 0 && <p className="muted">{ui("当前没有处于这个状态的主机。")}</p>}
      <div className="cluster-grid">{visibleRows.map(row => {
        const o = row.observation;
        const pending = checking.includes(row.id) || row.checking;
        const waiting = openingLogin.includes(row.id) || row.login?.state === 'waiting';
        const verifying = row.login?.state === 'verifying';
        const fresh = isFresh(o, now);
        const offerLogin = !row.paused && (!fresh || !o?.connected || !!row.login || waiting || row.sharing === 'idle' || (row.keepAlive && !row.holding));
        const verdict = evaluateMatch(o, need, now);
        return <article key={row.id} id={'cluster-card-' + row.id.toLowerCase()} tabIndex={-1} className="cluster-card">
          <header><Server size={20} aria-hidden="true"/><h2>{clusterLabel(row.id)}</h2>
            <div className="cluster-card-actions">
              <button type="button" className="icon-button cluster-pin" disabled={changing} aria-pressed={!!row.pinned}
                aria-label={(row.pinned ? ui("取消置顶 ") : ui("置顶 ")) + clusterLabel(row.id)} title={row.pinned ? ui("取消置顶") : ui("置顶")}
                onClick={() => void edit(row.id, row.pinned ? 'unpin' : 'pin')}><Pin size={16} aria-hidden="true" /></button>
              <button type="button" className="icon-button cluster-remove" disabled={changing} onClick={() => void edit(row.id, 'remove')}
              title={ui("从列表移除 ") + clusterLabel(row.id)} aria-label={ui("从列表移除 ") + clusterLabel(row.id)}><X size={16} aria-hidden="true" /></button>
            </div></header>
          <div className="cluster-keep">{!supportsKeepDuration
            ? <label><input type="checkbox" checked={!!row.keepAlive} disabled={changing}
              aria-label={ui("保持连接 ") + clusterLabel(row.id)} onChange={e => void configure({ id: row.id, keepAlive: e.target.checked })}/>{ui("保持连接")}</label>
            : <label>{ui("保持连接")}<select aria-label={ui("保持连接时长 ") + clusterLabel(row.id)} disabled={changing}
              value={row.keepAlive ? (row.keepMinutes ?? 0) : 'off'} onChange={e => {
                const value = e.target.value;
                const duration = Number(value);
                if (value === 'off') void configure({ id: row.id, keepAlive: false });
                else if (isKeepMinutes(duration)) void configure({ id: row.id, keepAlive: true, keepMinutes: duration });
              }}>
              <option value="off">{ui("关闭保持")}</option>
              {keepDurations.map(n => <option key={n} value={n}>{durationLabels[n]}</option>)}
            </select></label>}
            <small>{keepStatus(row)}</small></div>
          {row.paused && <p className="cluster-paused">{ui("监测已暂停")}{ o ? ui(" · 以下为上次读数") : '' }</p>}
          <dl><div><dt>{ui("登录")}</dt><dd>{waiting ? ui("等待终端登录") : verifying ? ui("正在验证连接") : !o ? ui("尚未检查") : !fresh ? ui("需要重新检查") : o.connected ? ui("可连接") : ui("未能确认")}</dd></div>
          {row.sharing && <div><dt>{ui("与本机 Codex 共享")}</dt><dd>{{
            ready: '可共同使用', idle: '已配置 · 等待登录', unconfigured: '未配置共享', unknown: '配置读取失败',
          }[row.sharing]}</dd></div>}
          <div><dt>{ui("任务系统")}</dt><dd>{o?.scheduler === 'direct' ? ui("未检测到队列工具") : o?.scheduler ?? ui("待确认")}</dd></div>
          <div><dt>VASP</dt><dd>{o?.vasp === 'binary' ? ui("找到 vasp_std") : o?.vasp === 'module' ? ui("找到软件模块") : ui("待确认")}</dd></div></dl>
          {row.sharing === 'ready' && <p className="cluster-login-status">{ui("在本机 Codex 中可使用")} <code>ssh {row.id}</code>。</p>}
          {row.sharing === 'unconfigured' && <details className="cluster-keep-help"><summary>{ui("如何配置双向共享")}</summary><p>{ui("把这三行加到 ~/.ssh/config 中这台主机的 Host 段内，再使用相同别名登录。")}</p><pre>{'ControlMaster auto\nControlPath ~/.ssh/cm-%n-%C\nControlPersist 10m'}</pre></details>}
          {o && <ClusterReadings observation={o} onTrack={() => onTrack(row.id)} />}
          {waiting && <p role="status" className="cluster-login-status">{ui("请在 Mac 终端按提示登录。若提示 OTP 或 Verification code，请输入验证器里的当前动态码。")}</p>}
          {verifying && <p role="status" className="cluster-login-status">{ui("正在通过本次登录读取资源…")}</p>}
          {row.login?.state === 'failed' && <p role="alert" className="notice amber">{row.login.message}</p>}
          {!row.login && !waiting && o?.issue && <p className="notice amber">{o.issue}</p>}
          {!row.paused && task && need !== 'unset' && <p className={'cluster-verdict' + (verdict === '符合条件' ? ' matched' : '')}>{verdict}</p>}
          <footer><small>{o ? ui("上次检查 ") + new Date(o.checkedAt).toLocaleString(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ui("尚无检查记录")}</small>
          <button className="text-button" disabled={changing} aria-label={(row.paused ? ui("恢复监测 ") : ui("暂停监测 ")) + clusterLabel(row.id)}
            onClick={() => void configure({ id: row.id, paused: !row.paused })}>{row.paused ? ui("恢复监测") : ui("暂停监测")}</button>
          {offerLogin && <button className="button primary" aria-label={ui("连入 ") + clusterLabel(row.id)}
            disabled={waiting || verifying || changing} onClick={() => void connect(row.id)}>
            <LogIn size={14} aria-hidden="true"/>{waiting ? ui("等待登录…") : verifying ? ui("验证中…") : ui("连入主机")}</button>}
          {!row.paused && <button className="button secondary" aria-label={ui("检查 ") + clusterLabel(row.id)} disabled={pending || waiting || verifying} onClick={() => void check(row.id)}><RefreshCw size={14} className={pending ? 'spin' : ''}/>{pending ? ui("读取中…") : ui("刷新资源")}</button>}</footer>
        </article>;
      })}</div>
      </section>
      <p className="muted small">{ui("匹配依据是队列响应和所选软件是否可见。提交前仍需核对项目配额、节点数、时限和所需 VASP 版本。")}</p>
      </> : !error && <p className="muted">{ui("还没有添加超算。首次连接可以从上方「新手配置 SSH」开始。")}</p>}
    </>}
  </div>;
}
