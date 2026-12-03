export type PlanScope = 'general' | 'special';
export type PlanRunner = 'python' | 'bash';
export interface PlanTask { id: string; title: string }
export interface PlanRef { planId: string; version: number }
export interface PlanSource { entryId: string; version: number }

export interface ScriptDraft {
  title: string;
  description: string;
  filename: string;
  runner: PlanRunner;
  script: string;
  note: string;
  basisTaskIds: string[];
}
export interface ScriptVersion extends Omit<ScriptDraft, 'basisTaskIds'> {
  version: number;
  sha256: string;
  createdAt: string;
  basisTasks: PlanTask[];
}
export interface ExecutionPlan {
  id: string;
  scope: PlanScope;
  parent?: PlanRef;
  source?: PlanSource;
  versions: ScriptVersion[];
}
export interface PlanBinding extends PlanRef { task: PlanTask }
export interface PlanCatalog { plans: ExecutionPlan[]; bindings: PlanBinding[] }
export type PlanAction =
  | { action: 'create'; scope: PlanScope; draft: ScriptDraft; source?: PlanSource; requestId?: string }
  | { action: 'revise'; planId: string; expectedVersion: number; draft: ScriptDraft }
  | { action: 'fork'; from: PlanRef; draft: ScriptDraft; requestId?: string }
  | { action: 'promote'; from: PlanRef }
  | { action: 'assign'; ref: PlanRef; taskIds: string[] };
