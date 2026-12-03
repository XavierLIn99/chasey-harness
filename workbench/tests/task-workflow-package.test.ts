// @vitest-environment node
import { mkdir, mkdtemp, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { createTaskServer } from '../task-server/server';

describe('the locally restored Workbench package', () => {
  it('discovers readable package definitions, previews their exact text, and serves the original archive offline', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chasey-workbench-'));
    const dataDir = join(root, 'data');
    const release = join(dataDir, 'workflow-packages', 'dft-skill-platform', '1.0.0');
    const tree = join(release, 'skill_platform');
    const archive = join(release, 'skill_platform-1.0.0.tar.gz');
    const app = await createTaskServer({ root, dataDir });
    try {
      await new Promise<void>((ready, reject) => {
        app.server.once('error', reject);
        app.server.listen(0, '127.0.0.1', ready);
      });
      const port = (app.server.address() as { port: number }).port;
      const base = 'http://127.0.0.1:' + port + '/api/v1/workflow-packages/dft-skill-platform';
      const preview = (path: string) => fetch(base + '/file?path=' + encodeURIComponent(path));
      const plan = (path: string) => fetch(base + '/plan?path=' + encodeURIComponent(path));
      expect((await fetch(base)).status).toBe(404);
      const workflow = 'workflows/go/workflow.yaml';
      const skill = 'skills/vasp-go-workflow/SKILL.md';
      const source = 'name: 几何优化\nsteps: []\n';
      const payload = gzipSync(Buffer.from('fixture archive'));
      await mkdir(join(tree, 'workflows', 'go'), { recursive: true });
      await mkdir(join(tree, 'skills', 'vasp-go-workflow'), { recursive: true });
      await mkdir(join(tree, 'pipelines'));
      const pipeline = 'pipelines/frequency_audit_only.yaml';
      await Promise.all([
        writeFile(join(tree, workflow), source), writeFile(join(tree, skill), '# Skill'),
        writeFile(join(tree, 'README.md'), '# Workbench\n'), writeFile(join(tree, 'VERSION_1.0.md'), '# 1.0'),
        writeFile(join(tree, pipeline), 'steps: [audit]\n'), writeFile(join(tree, 'FRAMEWORK.md'), '# Framework'),
        writeFile(join(tree, 'local-config.json'), 'private'), writeFile(archive, payload),
      ]);
      await symlink(archive, join(tree, 'pipelines', 'linked.yaml'));
      const response = await fetch(base);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        name: 'DFT Skill Platform / Workbench', version: '1.0.0', source: 'young.ng:~/skill_platform',
        workflows: [{ id: 'go', name: '几何优化（GO）', path: workflow }],
        skills: [{ id: 'vasp-go-workflow', path: skill }],
        pipelines: [{ id: 'frequency_audit_only', name: '频率结果核查', path: pipeline }],
        documents: [{ path: 'README.md' }, { path: 'VERSION_1.0.md' }, { path: 'FRAMEWORK.md' }],
      });
      expect(await (await preview(workflow)).json()).toEqual({ path: workflow, text: source });
      expect(await (await preview(pipeline)).json()).toEqual({ path: pipeline, text: 'steps: [audit]\n' });
      expect((await preview('pipelines/linked.yaml')).ok).toBe(false);
      expect((await preview('local-config.json')).ok).toBe(false);
      expect((await preview('../README.md')).ok).toBe(false);
      expect((await fetch(base, { method: 'POST' })).status).toBe(405);
      const download = await fetch(base + '/archive');
      expect(download.headers.get('Content-Disposition')).toContain('attachment; filename="skill_platform-1.0.0.tar.gz"');
      expect(Buffer.from(await download.arrayBuffer())).toEqual(payload);
      await writeFile(join(tree, workflow), 'schema_version: "1.0"\nentry_task: entry.task.yaml\nsuccess_criteria: [Accepted structure]\n');
      const parentTask = (child: string) => JSON.stringify({
        schema_version: '1.0', task_id: 'go-entry', purpose: 'Prepare and monitor.',
        inputs: { directory: 'Selected structure' }, outputs: { result: 'Report' },
        steps: [{ id: 'prepare', action: 'Prepare inputs.', subtask: child,
          routes: [{ condition: 'Inputs pass', evidence: 'Report exists', response: 'HUMAN_GATE', message: 'Approve submission.' }] },
          { id: 'monitor', action: 'Track the run.' }],
      });
      const entry = join(tree, 'workflows/go/entry.task.yaml'), prepare = join(tree, 'workflows/go/prepare.task.yaml');
      await writeFile(entry, parentTask('prepare.task.yaml'));
      await writeFile(prepare, JSON.stringify({ schema_version: '1.0', task_id: 'prepare', purpose: 'Build inputs.',
        inputs: { reference: 'Source POSCAR' }, steps: [{ id: 'generate', action: 'Generate candidate inputs.',
          checks: { candidate: 'Matches the selected structure' } }] }));
      const planned = await (await plan(workflow)).json();
      expect(planned.steps.map((s: {id: string}) => s.id)).toEqual(['prepare/generate', 'monitor']);
      expect(planned.description).toContain('Accepted structure');
      expect(planned.description).toContain('Selected structure');
      expect(planned.steps[0].description).toContain('Source POSCAR');
      expect(planned.steps[0].description).toContain('Approve submission.');
      expect(planned.steps[0].description).toContain('workflows/go/prepare.task.yaml#generate');
      await writeFile(join(tree, pipeline), JSON.stringify({
        schema_version: '1.0', description: 'Only validate the results', default_policy: 'report',
        steps: [{ id: 'audit_frequency', description: 'Audit written outputs.', workflow: 'vasp-final-frequency',
          input_root: '{study_root}', optional: true, human_gate_after: true }],
      }));
      expect(await (await plan(pipeline)).json()).toMatchObject({
        steps: [{ id: 'audit_frequency', optional: true, description: expect.stringContaining('{study_root}') }],
      });
      expect((await plan(skill)).ok).toBe(false);
      expect((await plan('workflows/go/prepare.task.yaml')).ok).toBe(false);
      await writeFile(entry, parentTask('../prepare.task.yaml'));
      expect((await plan(workflow)).ok).toBe(false);
      await writeFile(entry, parentTask('entry.task.yaml'));
      expect((await plan(workflow)).ok).toBe(false);
      await writeFile(entry, parentTask('prepare.task.yaml'));
      await rename(prepare, join(root, 'external.task.yaml'));
      await symlink(join(root, 'external.task.yaml'), prepare);
      expect((await plan(workflow)).ok).toBe(false);
      await truncate(join(tree, workflow), 1024 * 1024 + 1);
      expect((await preview(workflow)).ok).toBe(false);
      await rename(join(tree, 'workflows', 'go'), join(root, 'other'));
      await symlink(join(root, 'other'), join(tree, 'workflows', 'go'));
      expect((await preview(workflow)).ok).toBe(false);
      await rename(archive, join(root, 'backup'));
      await symlink(join(root, 'backup'), archive);
      expect((await fetch(base + '/archive')).ok).toBe(false);
    } finally {
      await app.shutdown();
      await rm(root, { recursive: true, force: true });
    }
  });
});
