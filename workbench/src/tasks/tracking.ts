import { z } from 'zod';
import { calculationNames, type ClusterJob, type ClusterRow } from './clusters';
import { jobRefKey, type JobRef, type Workspace } from './types';

export const metricLabels = {
  convergence: '结构收敛', maxForce: '可动原子最大力', ediffg: '收敛阈值', energy: '能量 E0',
  step: '离子步数', temperature: '温度', images: '图像数', mode: '振动模式',
} as const;
export type AutoMetric = keyof typeof metricLabels;
const metricKeys = Object.keys(metricLabels) as [AutoMetric, ...AutoMetric[]];
const fieldKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/, '标识须以英文字母开头，只能使用字母、数字、横线或下划线。')
  .refine(v => !Object.hasOwn(Object.prototype, v) && v !== 'prototype', '此标识已保留。');
const title = z.string().trim().min(1).max(80);
const safeFile = z.string().trim().min(1).max(240).refine(path => path.split('/').every(part =>
  /^[\p{L}\p{N}_-][\p{L}\p{N} ._-]*$/u.test(part.replaceAll('%j','0'))), '请填写作业目录内的相对文件名，例如 results/summary.json。');
const fileSource = z.object({ file:safeFile, format:z.enum(['json','text']), selector:z.string().trim().min(1).max(100)
  .regex(/^[^\u0000-\u001f\u007f]+$/, '字段不能包含控制字符。') }).strict().refine(s => s.format !== 'json' ||
  s.selector.split('.').every(part=>part.length>0), 'JSON 字段路径不能有空段。');
export type FileSource = z.infer<typeof fileSource>;
export const trackingFieldSchema = z.object({ id: fieldKey, name: title, kind: z.enum(['number','text']), unit: z.string().trim().max(32), source:fileSource.optional() }).strict();
export type TrackingField = z.infer<typeof trackingFieldSchema>;
export const trackingLibrarySchema = z.array(trackingFieldSchema).max(1000).refine(fields =>
  new Set(fields.map(f => f.id)).size === fields.length, '监测项库的标识不能重复。');
export const profileSchema = z.object({
  id: fieldKey.refine(v => v !== 'unknown'), name: title,
  metrics: z.array(z.enum(metricKeys)).max(metricKeys.length), fields: z.array(trackingFieldSchema).max(32),
  fieldRefs: z.array(fieldKey).max(32).optional(),
}).strict().refine(p => p.fields.length + (p.fieldRefs?.length ?? 0) <= 32, '每个类型最多可组合 32 个自定义监测项。')
  .refine(p => {
    const ids = [...p.fields.map(f => f.id), ...(p.fieldRefs ?? [])];
    return new Set(p.metrics).size === p.metrics.length && new Set(ids).size === ids.length;
  }, '同一类型的监测项标识不能重复。')
  .refine(p => !p.fieldRefs?.some(id => p.metrics.some(metric => metric === id)), '库监测项与已选内置指标的标识重复。');
export type TrackingProfile = z.infer<typeof profileSchema>;
const value = z.union([z.number().finite(), z.string().trim().min(1).max(512)]);
const job = { host: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,252}$/i), jobId: z.string().min(1).max(160).regex(/^[^\u0000-\u001f]+$/),
  submittedAt: z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/).optional(), name: z.string().max(200).optional() };
export const monitorSchema = z.object({ ...job, typeId: fieldKey.optional(),
  readings: z.array(z.object({ profile: fieldKey, field: fieldKey, value }).strict()).max(256) }).strict();
export type JobMonitor = z.infer<typeof monitorSchema>;
export const jobUpdateSchema = z.object({ ...job, typeId: fieldKey.nullable().optional(), valuesFor: fieldKey.optional(),
  values: z.record(fieldKey,value.nullable()).optional(),
}).strict().refine(p => p.typeId !== undefined || Object.keys(p.values ?? {}).length > 0, '请选择任务类型或填写监测值。');
export type JobUpdate = z.infer<typeof jobUpdateSchema>;

const presetMetrics: Record<keyof typeof calculationNames, AutoMetric[]> = {
  go: ['maxForce','ediffg','energy','step','convergence'], static: ['energy'],
  md: ['step','energy','temperature'], frequency: ['mode'], neb: ['images'],
};
export function rawProfiles(w: Pick<Workspace,'trackingTypes'>): TrackingProfile[] {
  const overrides = new Map((w.trackingTypes ?? []).map(p => [p.id, p]));
  const presets = (Object.keys(calculationNames) as (keyof typeof calculationNames)[]).map(id =>
    overrides.get(id) ?? {id, name:calculationNames[id], metrics:presetMetrics[id], fields:[]});
  return [...presets, ...(w.trackingTypes ?? []).filter(p => !Object.hasOwn(calculationNames,p.id))];
}

function expandProfile(profile: TrackingProfile, library: ReadonlyMap<string, TrackingField>): TrackingProfile {
  const { fieldRefs, ...definition } = profile;
  if (!fieldRefs?.length) return definition;
  const ids = new Set(profile.fields.map(field => field.id));
  const shared = fieldRefs.map(id => {
    const field = library.get(id);
    if (!field) throw Error('任务类型“' + profile.name + '”引用了不存在的库监测项：' + id);
    if (ids.has(id) || profile.metrics.some(metric => metric === id)) throw Error('任务类型中的监测项标识重复：' + id);
    ids.add(id);
    return field;
  });
  return { ...definition, fields:[...profile.fields, ...shared] };
}

/** Expand references for a draft check or a single consumer. Persist the raw definition. */
export function resolveProfile(profile: TrackingProfile, library: readonly TrackingField[] = []): TrackingProfile {
  return expandProfile(profile, new Map(library.map(f => [f.id, f])));
}

export function profiles(w: Pick<Workspace,'trackingTypes' | 'trackingLibrary'>): TrackingProfile[] {
  const library = new Map((w.trackingLibrary ?? []).map(f => [f.id, f]));
  return rawProfiles(w).map(profile => expandProfile(profile, library));
}

export const libraryEditSchema = z.union([
  z.object({ field:trackingFieldSchema, expected:trackingFieldSchema.nullable().optional() }).strict(),
  z.object({ remove:fieldKey, expected:trackingFieldSchema.nullable().optional() }).strict(),
]);
export class TrackingConflictError extends Error {}

/** Apply one library edit only after all referencing profiles and saved readings are verified. */
export function editTrackingLibrary(w: Workspace, edit: z.infer<typeof libraryEditSchema>) {
  const current = w.trackingLibrary ?? [];
  const id = 'field' in edit ? edit.field.id : edit.remove;
  const existing = current.find(field => field.id === id) ?? null;
  const canonical = (f: TrackingField | null) => JSON.stringify(f && trackingFieldSchema.parse(f));
  if (edit.expected !== undefined && canonical(edit.expected) !== canonical(existing)) {
    throw new TrackingConflictError('监测项已经更改，请重新读取后再保存。');
  }
  const referencing = rawProfiles(w).filter(profile => profile.fieldRefs?.includes(id));
  if ('remove' in edit && referencing.length) {
    throw new TrackingConflictError('请先从以下任务类型移除该项：' + referencing.map(p => p.name).join('、'));
  }
  if ('field' in edit && existing && !existing.source &&
      (existing.unit !== edit.field.unit || existing.kind !== edit.field.kind || edit.field.source)) {
    const affected = new Set(referencing.map(p => p.id));
    if (w.jobMonitors?.some(job => job.readings.some(r => r.field === id && affected.has(r.profile)))) {
      throw new TrackingConflictError('该项已有手动读数，请先清空读数再修改单位、值类型或读取方式。');
    }
  }
  const next = current.filter(field => field.id !== id);
  if ('field' in edit) {
    if (existing) next.splice(current.indexOf(existing), 0, edit.field);
    else next.push(edit.field);
  }
  const library = trackingLibrarySchema.parse(next);
  validateTracking({ ...w, trackingLibrary:library });
  w.trackingLibrary = library;
}

export function validateTracking(w: Workspace) {
  if (!w.trackingTypes && !w.jobMonitors && !w.trackingLibrary) return;
  const types = profiles(w);
  if (new Set(w.trackingTypes?.map(p=>p.id)).size !== (w.trackingTypes?.length ?? 0)) throw Error('任务类型标识重复。');
  if (new Set(types.map(p=>p.name)).size !== types.length) throw Error('任务类型名称重复。');
  const map = new Map(types.map(t => [t.id,t]));
  const jobs = w.jobMonitors ?? [];
  if (new Set(jobs.map(jobRefKey)).size !== jobs.length) throw Error('同一作业有重复监测记录。');
  for (const j of jobs) {
    if (j.typeId && !map.has(j.typeId)) throw Error('任务类型不存在。');
    const seen = new Set<string>();
    for (const r of j.readings) {
      const field = map.get(r.profile)?.fields.find(f=>f.id===r.field);
      if (!field || field.source || (field.kind==='number') !== (typeof r.value==='number')) throw Error('已记录的监测值与字段不匹配。请先清空该项数据，再移除字段或修改数值类型。');
      const k = r.profile + ':' + r.field;
      if (seen.has(k)) throw Error('监测项重复。');
      seen.add(k);
    }
  }
}
export function updateMonitor(w: Workspace, patch: JobUpdate, detected?: string) {
  const key = jobRefKey(patch), jobs = w.jobMonitors ?? [];
  const old = jobs.find(j => jobRefKey(j) === key);
  const item: JobMonitor = { host:patch.host, jobId:patch.jobId, submittedAt:patch.submittedAt,
    name:patch.name ?? old?.name, typeId:patch.typeId === null ? undefined : patch.typeId ?? old?.typeId, readings:[...(old?.readings ?? [])] };
  const effective = item.typeId ?? detected;
  if (patch.values && Object.keys(patch.values).length) {
    const profile = profiles(w).find(t => t.id === (patch.valuesFor ?? effective));
    if (!profile) throw Error('请指定这些监测值所属的任务类型。');
    for (const [id,v] of Object.entries(patch.values)) {
      const field = profile.fields.find(f=>f.id===id);
      if (!field) throw Error('未定义的监测项：' + id);
      if (v !== null && field.source) throw Error('此项由输出文件自动读取。');
      if (v !== null && (field.kind==='number') !== (typeof v==='number')) throw Error('数值类型不正确：' + field.name);
      item.readings = item.readings.filter(r=>r.profile!==profile.id || r.field!==id);
      if (v !== null) item.readings.push({ profile:profile.id, field:id, value:v });
    }
  }
  w.jobMonitors = jobs.filter(j=>jobRefKey(j)!==key);
  if (item.typeId || item.readings.length) w.jobMonitors.push(item);
}
export function trackedJob(row: ClusterRow, job: ClusterJob): JobRef {
  return {host:row.id, jobId:job.id, submittedAt:job.submittedAt};
}
export function trackingJobs(row: ClusterRow, w: Workspace): ClusterJob[] {
  const sampled = row.observation?.jobs?.sample ?? [];
  const seen = new Set(sampled.map(j => jobRefKey(trackedJob(row,j))));
  const retained = [...(w.jobLinks ?? []), ...(w.jobMonitors ?? [])].filter(j => {
    const key = jobRefKey(j);
    if (j.host !== row.id || seen.has(key)) return false;
    seen.add(key); return true;
  });
  return [...sampled, ...retained.map(j => ({id:j.jobId, name:j.name, submittedAt:j.submittedAt, state:'未列入当前快照'}))];
}

export function ruleKey(f: TrackingProfile['fields'][number]): string {
  return JSON.stringify([f.source?.file, f.source?.format, f.source?.selector, f.kind]);
}
export function fileReadings(job: ClusterJob, profile?: TrackingProfile) {
  const values: Record<string, {value?:number|string; issue?:string}> = {};
  if (!profile || !job.files || job.files.profile !== profile.id) return values;
  for (const f of profile.fields) {
    const r = job.files.readings[f.id];
    if (f.source && r && r.rule === ruleKey(f)) values[f.id] = {value:r.value, issue:r.issue};
  }
  return values;
}
