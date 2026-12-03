import type { ClusterObservation } from './clusters';

export function ClusterReadings({ observation: o, onTrack }: { observation: ClusterObservation; onTrack?: () => void }) {
  if (!o.connected) return null;
  if (o.scheduler === 'direct') {
    const h = o.host;
    return <dl className="cluster-readings">
      <div><dt>逻辑 CPU</dt><dd>{h?.cpu ?? '未读到'}</dd></div>
      <div><dt>可用内存</dt><dd>{h?.memoryMiB != null ? (h.memoryMiB / 1024).toFixed(1) + ' GiB' : '未读到'}</dd></div>
      <div><dt>1 分钟平均负载</dt><dd>{h?.load ?? '未读到'}</dd></div>
    </dl>;
  }
  if (!o.scheduler) return null;
  return <div className="cluster-readings">
    {o.queueReady === false && <p className="muted small">尚未确认有可用队列。</p>}
    {o.capacity?.length ? <details><summary>查看队列容量</summary><ul>{o.capacity.map(c =>
      <li key={c.name}><strong>{c.name}</strong> · 共 {c.total} {c.unit}{c.idle !== null && '，空闲 ' + c.idle}</li>)}</ul></details>
      : <p className="muted small">队列容量未读到</p>}
    {onTrack && (o.jobs ? <details><summary>我的作业 · {o.jobs.total} 条记录</summary>
      {!o.jobs.total ? <p>当前队列中没有你的作业。</p> : <ul>{o.jobs.sample.map((job, i) =>
        <li key={i}><code>{job.id}</code> · {job.state}</li>)}</ul>}
      {o.jobs.total > o.jobs.sample.length && <p>显示前 {o.jobs.sample.length} 条。</p>}
      <button className="text-button" onClick={onTrack}>打开任务追踪</button>
    </details> : <p className="muted small">个人作业列表未读到</p>)}
  </div>;
}
