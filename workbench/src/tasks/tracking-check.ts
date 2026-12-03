import type { TrackingProfile } from './tracking';

export interface TrackingCheckInput {
  host: string;
  jobId: string;
  submittedAt: string;
  profile: TrackingProfile;
}

export interface TrackingCheckItem {
  id: string;
  name: string;
  source: 'vasp' | 'file' | 'manual';
  file?: string;
  selector?: string;
  unit: string;
  status: 'read' | 'missing' | 'manual';
  value?: number | string;
  issue?: string;
}

export interface TrackingCheckResult {
  host: string;
  jobId: string;
  submittedAt: string;
  checkedAt: string;
  status: 'checked' | 'unavailable';
  directory?: string;
  state?: string;
  issue?: string;
  items: TrackingCheckItem[];
}
