import type { ProjectResource, ProjectResourceBindings } from './project-resources';
import type { JobMonitor, TrackingField, TrackingProfile } from './tracking';
import type { ComputeNeed } from './clusters';
import type { WorkflowRef } from './workflow-library';
export type TaskStatus = 'todo' | 'running' | 'done' | 'failed';
export interface WorkflowTaskSource {
  packageId: 'dft-skill-platform'; version: '1.0.0'; path: string; requestFingerprint: string;
}
export interface ProjectTaskType {
  id: string; projectId: string; name: string; workflow?: WorkflowRef;
}
export interface Task {
  id: string; title: string; description: string; parentId: string | null;
  status: TaskStatus; position: { x: number; y: number }; collapsed: boolean;
  computeNeed?: ComputeNeed;
  projectResources?: ProjectResourceBindings;
  workflowSource?: WorkflowTaskSource;
  librarySource?: WorkflowRef;
  projectTypeId?: string;
  projectCreationFingerprint?: string;
  tools?: WorkflowRef[];
  notes: string; createdAt: string; updatedAt: string;
}
/** source must finish before target can start. Hierarchy is stored separately. */
export interface Dependency { id: string; source: string; target: string }
export interface JobRef { host: string; jobId: string; submittedAt?: string }
export interface JobLink extends JobRef { taskId: string; name?: string }
export function jobRefKey(ref: JobRef) {
  return JSON.stringify([ref.host, ref.jobId, ref.submittedAt ?? '']);
}
export interface PlanItem { id: string; title: string; description: string; dependsOn: string[] }
export interface TaskRun {
  id: string; taskId: string; mode: 'plan' | 'execute' | 'draft';
  source?: 'MCP' | 'API' | 'DeepSeek' | 'Kimi'; model?: string;
  status: 'running' | 'succeeded' | 'failed' | 'cancelled';
  startedAt: string; finishedAt?: string; output: string; error?: string;
  plan?: PlanItem[]; applied?: boolean; directory?: string; exitCode?: number;
}
export interface Workspace {
  schemaVersion: 1; revision: number; name: string;
  tasks: Task[]; dependencies: Dependency[]; runs: TaskRun[];
  projectTaskTypes?: ProjectTaskType[];
  jobLinks?: JobLink[];
  trackingTypes?: TrackingProfile[];
  trackingLibrary?: TrackingField[];
  jobMonitors?: JobMonitor[];
  updatedAt: string;
}
export interface SiblingPosition { siblingId: string; side: 'before' | 'after' }
export type Operation =
  | { type: 'editProjectResource'; projectId: string; action: 'add' | 'remove'; resource: ProjectResource }
  | ({ type: 'linkJob'; taskId: string | null; name?: string } & JobRef)
  | { type: 'addTask'; id?: string; title: string; description?: string; parentId?: string | null; relativeTo?: SiblingPosition }
  | { type: 'saveProjectTaskType'; definition: ProjectTaskType; expected?: ProjectTaskType | null }
  | { type: 'deleteProjectTaskType'; projectId: string; id: string }
  | { type: 'classifyProjectTask'; taskId: string; typeId: string | null }
  | { type: 'createProjectTask'; id: string; projectId: string; typeId: string | null; title: string; description?: string; expectedWorkflow?: WorkflowRef | null; relativeTo?: SiblingPosition }
  | { type: 'moveTask'; id: string; parentId: string | null; relativeTo?: SiblingPosition }
  | { type: 'addWorkflowPlan'; rootId: string; title: string; description: string; parentId?: string | null; sourcePath: string; steps: PlanItem[] }
  | { type: 'updateTask'; id: string; patch: Partial<Pick<Task, 'title' | 'description' | 'notes' | 'status' | 'collapsed' | 'position' | 'computeNeed'>> }
  | { type: 'deleteTask'; id: string }
  | { type: 'addDependency'; source: string; target: string }
  | { type: 'removeDependency'; id: string }
  | { type: 'applyPlan'; runId: string }
  | { type: 'layout'; positions: Array<{ id: string; x: number; y: number }> }
  | { type: 'renameWorkspace'; name: string };
export interface RuntimeStatus {
  codex: { available: boolean; loggedIn: boolean; version?: string; error?: string };
  storagePath: string;
}
