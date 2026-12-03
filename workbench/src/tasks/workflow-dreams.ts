export interface DreamState {
  enabled: boolean;
  running: boolean;
  nextRunAt: string | null;
  lastRun: {
    finishedAt: string;
    scanned: number;
    partial: number;
    created: number;
    entryIds: string[];
    unchanged: boolean;
  } | null;
  recentEntryIds?: string[];
  error: string | null;
}

export interface DreamReflection {
  purpose: string;
  steps: string[];
  checks: string[];
  questions: string[];
}
