import { ui } from './interface-language';
import { evaluateMatch, isFresh, type ClusterRow, type ComputeNeed } from './clusters';

const categories = {
  connected: { label: ui("可连接"), color: '#357969' },
  matched: { label: ui("符合任务条件"), color: '#357969' },
  environment: { label: ui("运行环境待确认"), color: '#7764aa' },
  unconfirmed: { label: ui("连接未确认"), color: '#ad712c' },
  expired: { label: ui("需要复查"), color: '#8f84ad' },
  paused: { label: ui("已暂停监测"), color: '#75808e' },
  unchecked: { label: ui("尚未检查"), color: '#8994a3' },
};
export type ChartGroupId = keyof typeof categories;

function classify(row: ClusterRow, need: ComputeNeed, now: number): ChartGroupId {
  if (row.paused) return 'paused';
  const observation = row.observation;
  if (!observation) return 'unchecked';
  if (!isFresh(observation, now)) return 'expired';
  if (!observation.connected) return 'unconfirmed';
  if (need === 'unset') return 'connected';
  return evaluateMatch(observation, need, now) === '符合条件' ? 'matched' : 'environment';
}

export function groupClusters(rows: ClusterRow[], need: ComputeNeed, now: number) {
  const ids: ChartGroupId[] = need === 'unset' ? ['connected'] : ['matched', 'environment'];
  ids.push('unconfirmed', 'expired', 'unchecked');
  if (rows.some(row => row.paused)) ids.push('paused');
  const groups = ids.map(id => ({ id, ...categories[id], rows: [] as ClusterRow[] }));
  const byId = new Map(groups.map(group => [group.id, group]));
  for (const row of rows) byId.get(classify(row, need, now))!.rows.push(row);
  return groups;
}

interface Props {
  groups: ReturnType<typeof groupClusters>;
  total: number;
  taskMode: boolean;
  filter: ChartGroupId | null;
  onFilter: (filter: ChartGroupId | null) => void;
}

export function ClusterChart({ groups, total, taskMode, filter, onFilter }: Props) {
  return <figure className="cluster-chart" aria-labelledby="cluster-chart-title">
    <figcaption>
      <h2 id="cluster-chart-title">{taskMode ? ui("任务匹配分布") : ui("连接状态分布")}</h2>
      <span>{ui("共")} {total} {ui("台超算")}</span>
    </figcaption>
    <div className="cluster-bars">
      {groups.map(group => {
        const count = group.rows.length;
        const selected = filter === group.id;
        return <button type="button" key={group.id} className="cluster-bar" aria-pressed={selected}
          disabled={!count && !selected} aria-controls="cluster-results"
          aria-label={ui("{0}，{1} 台，筛选主机", [group.label, count])}
          onClick={() => onFilter(selected ? null : group.id)}>
          <span>{group.label}</span>
          <span className="cluster-bar-track" aria-hidden="true"><span style={{
            width: `${total ? count / total * 100 : 0}%`, backgroundColor: group.color,
          }} /></span>
          <strong>{count}</strong>
        </button>;
      })}
    </div>
    <p className="muted small">{ui("点击状态条可筛选下方主机。")}</p>
  </figure>;
}
