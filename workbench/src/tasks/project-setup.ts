export type EnvironmentInput = {
  directory: string;
  name: string;
  kind: 'venv' | 'conda';
  executable?: string;
  packages: string[];
};

export type EnvironmentPreview = {
  id: string;
  target: string;
  packages: string[];
  kind: EnvironmentInput['kind'];
  executable: string;
};

export type ProjectAppInput = { source: string; directory: string };
export type ProjectAppPreview = { id: string; source: string; target: string; name: string };

export type ProjectRun = {
  id: string;
  status: 'running' | 'succeeded' | 'failed';
  stage: string;
  target: string;
  interpreter?: string;
  error?: string;
};
