export const clusterNames = { archer2: 'ARCHER2', oasis3: 'Oasis3' } as const;
export type ClusterId = string;
export function isBuiltInCluster(id: string): id is keyof typeof clusterNames {
  return Object.hasOwn(clusterNames, id);
}
export function clusterLabel(id: string) { return isBuiltInCluster(id) ? clusterNames[id] : id; }
export interface SshHostList { aliases: string[]; includes: boolean }
// Zero means no application-imposed deadline for an enabled connection.
export const keepDurations = [30, 60, 240, 0] as const;
export type KeepMinutes = typeof keepDurations[number];
export function isKeepMinutes(value: unknown): value is KeepMinutes {
  return keepDurations.some(minutes => minutes === value);
}
export type ComputeNeed = 'unset' | 'batch' | 'vasp' | 'direct';
export const calculationNames = { go: '结构优化（GO）', static: '静态单点', md: '分子动力学', neb: '弹性带（NEB）', frequency: '振动频率' } as const;
export interface JobCalculation {
  software: 'VASP';
  basis: 'input' | 'output';
  type?: keyof typeof calculationNames;
  step?: number;
  energy?: number;
  maxForce?: number;
  temperature?: number;
  mode?: number;
  images?: number;
  ediffg?: number;
  nsw?: number;
  convergence?: 'reached' | 'unconfirmed' | 'limit';
}
export interface ClusterJob {
  id: string;
  state: string;
  name?: string;
  account?: string;
  submittedAt?: string;
  directory?: string;
  calculation?: JobCalculation;
  /** Present only on a one-job, read-only diagnostic response. */
  draftInspection?: 'complete' | 'shared' | 'no-start';
  files?: {profile:string; readings:Record<string,{rule:string; value?:number|string; issue?:string}>};
}
export interface ClusterObservation {
  checkedAt: string;
  connected: boolean;
  scheduler: 'Slurm' | 'PBS' | 'Grid Engine' | 'qstat' | 'direct' | null;
  queueReady?: boolean;
  capacity?: { name: string; unit: 'CPU' | 'slots'; total: number; idle: number | null }[];
  jobs?: { total: number; sample: ClusterJob[] };
  host?: { cpu: number | null; memoryMiB: number | null; load: number | null };
  vasp: 'binary' | 'module' | null;
  issue?: string;
}
export type SshSharingState = 'ready' | 'idle' | 'unconfigured' | 'unknown';
export interface ClusterRow {
  sharing?: SshSharingState;
  id: ClusterId;
  observation: ClusterObservation | null;
  pinned?: boolean;
  paused?: boolean;
  checking?: boolean;
  keepAlive?: boolean;
  keepMinutes?: KeepMinutes;
  keepUntil?: number;
  holding?: boolean;
  login?: { state: 'waiting' | 'verifying' | 'failed' | 'expired'; message?: string };
}
export function pinnedFirst(rows: ClusterRow[]) {
  return [...rows.filter(row => row.pinned), ...rows.filter(row => !row.pinned)];
}
export const refreshIntervals = [0, 1, 5, 15] as const;
export interface MonitorSnapshot { rows: ClusterRow[]; minutes: number; supportsKeepDuration?: boolean }
export const freshForMs = 15 * 60 * 1000;
export function isFresh(observation: ClusterObservation | null, now = Date.now()) {
  if (!observation) return false;
  const age = now - Date.parse(observation.checkedAt);
  return age >= 0 && age < freshForMs;
}
export function evaluateMatch(o: ClusterObservation | null, need: ComputeNeed, now = Date.now()) {
  if (!o) return '尚未检查';
  if (!isFresh(o, now)) return '检查已过期';
  if (!o.connected) return '连接未确认';
  if (need === 'unset') return '待选任务需求';
  if (need === 'direct') return o.scheduler === 'direct' ? '符合条件' : '未确认可直接运行';
  if (o.scheduler === 'direct') return '主机没有队列工具';
  if (!o.scheduler || o.queueReady === false) return '队列未确认';
  if (need === 'vasp' && !o.vasp) return 'VASP 未确认';
  return '符合条件';
}
