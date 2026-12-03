import { z } from 'zod';
import type { ClusterJob, ClusterRow } from './clusters';
import { jobRefKey, type JobLink, type Workspace } from './types';

const host = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/);
function normalizeDirectory(path:string) {
  const parts:string[] = [];
  for (const part of path.split('/')) {
    if(part === '..') parts.pop();
    else if(part && part !== '.') parts.push(part);
  }
  return '/' + parts.join('/');
}
const location = z.object({
  host,
  path: z.string().min(1).max(4096).startsWith('/').regex(/^[^\u0000-\u001f\u007f]+$/).transform(normalizeDirectory),
}).strict();
export type ProjectDirectory = z.infer<typeof location>;
const computeHost = host.refine(id => id !== 'local', '请选择一台超算');
const dirKey = (ref: ProjectDirectory) => JSON.stringify([ref.host,ref.path]);
export const projectResourcesSchema = z.object({
  hosts: z.array(computeHost).max(128).refine(hosts => new Set(hosts).size === hosts.length),
  directories: z.array(location).max(256).refine(dirs => new Set(dirs.map(dirKey)).size === dirs.length),
}).strict();
export type ProjectResourceBindings = z.infer<typeof projectResourcesSchema>;
export const resourceSchema = z.discriminatedUnion('kind', [
  z.object({kind:z.literal('host'),host:computeHost}).strict(),
  location.extend({kind:z.literal('directory')}),
]);
export type ProjectResource = z.infer<typeof resourceSchema>;

export function editProjectResource(current: ProjectResourceBindings | undefined, ref: ProjectResource, action: 'add'|'remove'): ProjectResourceBindings {
  const {hosts = [], directories = []} = current ?? {};
  if (ref.kind === 'host') return {directories, hosts: action === 'remove' ? hosts.filter(id => id !== ref.host) : [...new Set([...hosts,ref.host])]};
  const kept = directories.filter(d => dirKey(d) !== dirKey(ref));
  return {hosts, directories: action === 'remove' ? kept : kept.length === directories.length ? [...directories,{host:ref.host,path:ref.path}] : directories};
}

export function projectJobs(workspace: Workspace, projectId: string, rows: ClusterRow[]) {
  const childIds = new Map<string, string[]>();
  for (const task of workspace.tasks) if (task.parentId) {
    const children = childIds.get(task.parentId) ?? [];
    children.push(task.id); childIds.set(task.parentId,children);
  }
  const memberIds = new Set([projectId]);
  for (const id of memberIds) for (const child of childIds.get(id) ?? []) memberIds.add(child);
  return jobsForMembers(workspace, memberIds, rows);
}

export function jobsForMembers(workspace: Workspace, memberIds: ReadonlySet<string>, rows: ClusterRow[]) {
  const links = (workspace.jobLinks ?? []).filter(link => memberIds.has(link.taskId));
  const samples = new Map<string,ClusterJob>();
  const hosts = new Map(rows.map(row => [row.id,row]));
  for (const row of rows) for (const job of row.observation?.jobs?.sample ?? []) {
    samples.set(jobRefKey({host:row.id,jobId:job.id,submittedAt:job.submittedAt}),job);
  }
  return links.map((link:JobLink) => ({link, row:hosts.get(link.host), job:samples.get(jobRefKey(link))}));
}
