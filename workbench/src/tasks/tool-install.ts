export type InstallTool = 'vesta' | 'ovito' | 'conda' | 'python' | 'pypi' | 'other';
import type { AssistantChoiceId } from './assistant-choice.js';
export type InstallAssistant = Exclude<AssistantChoiceId, 'none'>;
export type ToolInstallQuery = { tool: InstallTool; checkId?: string; distribution?: string; channel?: 'stable' | 'development' };
export type ToolArtifact = { fileName: string; url: string; label: string; sha256?: string; bytes?: number };
export type ToolRelease = { version?: string; page?: string; source: string; note?: string; artifact?: ToolArtifact };
export type InstalledTool = { status: 'found' | 'missing' | 'unchecked'; version?: string; path?: string; message: string };
export type ToolInstallReport = {
  id: string; name: string; tool: InstallTool; channel?: 'stable' | 'development'; distribution?: string; platform: string; arch: string;
  checkedAt: string; installed: InstalledTool; release: ToolRelease; comparison: string;
};
export type ToolInstallAdvice = { mode: 'generated' | 'handoff'; text: string };
export type ToolDownload = {
  id: string; status: 'running' | 'succeeded' | 'failed'; received: number; total?: number; path: string; error?: string;
};
