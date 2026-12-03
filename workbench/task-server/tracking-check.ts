import { z } from 'zod';
import type { ClusterJob } from '../src/tasks/clusters.js';
import { fileReadings, metricLabels, profileSchema, type AutoMetric, type TrackingProfile } from '../src/tasks/tracking.js';
import type { TrackingCheckItem, TrackingCheckResult } from '../src/tasks/tracking-check.js';
import type { clusterRegistry } from './clusters.js';
import { draftFileRules } from './cluster-inspection.js';
import { isHostAlias } from './ssh-config.js';

export const checkJobRefSchema = z.object({
  host: z.string().refine(isHostAlias, '请选择已登记的超算。'),
  jobId: z.string().regex(/^[0-9][a-zA-Z0-9_.+,\[\]%:-]{0,99}$/, '请选择 Slurm 作业。'),
  submittedAt: z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/, '请刷新作业以获取提交时间。'),
}).strict();
type CheckRef = z.infer<typeof checkJobRefSchema>;
type Registry = Pick<ReturnType<typeof clusterRegistry>, 'list' | 'probeDraft'>;

const nativeRules: Record<AutoMetric, {file:string; selector:string; unit:string}> = {
  convergence: {file:'OUTCAR、OSZICAR', selector:'结构收敛停止标记与离子步上限', unit:''},
  maxForce: {file:'OUTCAR、POSCAR', selector:'完整 TOTAL-FORCE 力表及可动原子', unit:'eV/Å'},
  ediffg: {file:'INCAR、OUTCAR', selector:'EDIFFG', unit:''},
  energy: {file:'OSZICAR', selector:'E0', unit:'eV'},
  step: {file:'OSZICAR', selector:'最近一条完整离子步记录', unit:'步'},
  temperature: {file:'OSZICAR', selector:'T', unit:'K'},
  images: {file:'INCAR、OUTCAR', selector:'IMAGES', unit:''},
  mode: {file:'OUTCAR', selector:'最近一条振动模式记录', unit:''},
};
const convergenceLabels = {
  reached:'已读到结构收敛停止标记', limit:'已达离子步数上限，收敛未确认', unconfirmed:'尚未读到结构收敛标记',
};

function items(profile: TrackingProfile, ref: CheckRef, job?: ClusterJob, issue?: string): TrackingCheckItem[] {
  const result: TrackingCheckItem[] = [];
  const calc = job?.calculation;
  for (const metric of profile.metrics) {
    const raw = calc?.[metric];
    const item: TrackingCheckItem = {id:metric, name:metricLabels[metric], source:'vasp', ...nativeRules[metric], status:'missing'};
    if (raw === undefined || issue) {
      item.issue = issue ?? (metric === 'maxForce' ? '未读到可核对的完整力表或可动原子约束。' : '本次计算暂未读到该指标。');
    } else {
      item.status = 'read';
      item.value = typeof raw === 'string' ? convergenceLabels[raw] : raw;
      if (metric === 'ediffg' && typeof raw === 'number' && raw !== 0) item.unit = raw < 0 ? 'eV/Å' : 'eV';
    }
    result.push(item);
  }
  const readings = job ? fileReadings(job,profile) : {};
  for (const field of profile.fields) {
    const base = {id:field.id, name:field.name, unit:field.unit};
    if (!field.source) {
      result.push({...base, source:'manual', status:'manual', issue:'此项由手动填写或本机 API 更新。'});
      continue;
    }
    const item: TrackingCheckItem = {...base, source:'file', file:field.source.file.replaceAll('%j',ref.jobId),
      selector:field.source.selector, status:'missing'};
    const data = readings[field.id];
    if (!issue && data?.value !== undefined) {
      item.status = 'read';
      item.value = data.value;
    } else item.issue = issue ?? data?.issue ?? '未收到此项的文件读数。';
    result.push(item);
  }
  return result;
}

/** Read an unsaved, fully resolved template against one registered job without publishing a snapshot. */
export async function checkTrackingDraft(registry: Registry, refInput: CheckRef, expandedProfile: TrackingProfile): Promise<TrackingCheckResult> {
  const ref = checkJobRefSchema.parse(refInput);
  const profile = profileSchema.parse(expandedProfile);
  const row = (await registry.list()).find(r=>r.id===ref.host);
  const cached = row?.observation?.jobs?.sample.find(j=>j.id===ref.jobId && j.submittedAt===ref.submittedAt);
  const finish = (issue?: string, job?: ClusterJob): TrackingCheckResult => ({
    ...ref, checkedAt:new Date().toISOString(), status:issue ? 'unavailable' : 'checked',
    directory:job?.directory, state:job?.state, issue, items:items(profile,ref,job,issue),
  });
  if (!row) return finish('这台主机未加入超算资源。');
  if (row.paused) return finish('主机监测已暂停。请恢复监测后再检查。');
  if (row.observation?.scheduler !== 'Slurm') return finish('此主机尚未读到 Slurm 队列。');
  if (!cached?.directory?.startsWith('/')) return finish('当前队列快照没有该作业及其工作目录。请刷新作业并重新选择。');
  const rules = draftFileRules(profile,{jobId:ref.jobId, submittedAt:ref.submittedAt, directory:cached.directory});
  try {
    const live = await registry.probeDraft(ref.host,rules);
    if (!live.connected) return finish(live.issue ?? '未能读取当前主机。');
    if (live.scheduler !== 'Slurm' || !live.jobs) return finish('未能读取当前 Slurm 队列。请确认连接与队列权限。');
    const job = live.jobs.sample.find(j=>j.id===ref.jobId && j.submittedAt===ref.submittedAt);
    if (!job) return finish('作业已离开队列，或作业号已被另一批次使用。请刷新后重新选择。');
    if (job.directory !== cached.directory) return finish('作业工作目录已变更，请刷新后重新选择。', job);
    if (!['RUNNING','COMPLETING'].includes(job.state)) return finish('此作业尚未运行或不在收尾阶段。', job);
    if (job.draftInspection === 'shared') return finish('多个运行作业共用此目录，无法确认输出属于哪个作业。', job);
    if (job.draftInspection === 'no-start') return finish('队列未返回有效的开始时间，无法核对本次作业的输出。', job);
    if (job.draftInspection !== 'complete') return finish('远端读取未完成，请确认主机有 Python 3 并稍后重试。', job);
    return finish(undefined,job);
  } catch (error) {
    return finish(error instanceof Error ? error.message : '读取主机失败。');
  }
}
