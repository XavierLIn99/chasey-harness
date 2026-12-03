// @vitest-environment node
import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildInspection, fileRules, inspection, parseInspection } from '../task-server/cluster-inspection';
import { createInitialWorkspace } from '../src/tasks/model';
import { fileReadings, type TrackingProfile } from '../src/tasks/tracking';

test('queue names and projects survive scientific inspection; a queued job cannot inherit an old convergence result', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chasey-job-'));
  const directory = join(root, "structure $1 'a b");
  try {
    await mkdir(directory);
    await writeFile(join(directory, 'INCAR'), 'IBRION = 2 ; NSW = 10 ! EDIFFG = 0\nEDIFFG = -0.025\n');
    const output = 'vasp.6.4.2\nexecuted on LinuxIFC date 2026.01.02  04:00:01\n';
    const marker = 'reached required accuracy - stopping structural energy minimisation\n';
    await writeFile(join(directory, 'OUTCAR'), output + marker);
    await writeFile(join(directory, 'OSZICAR'), 'DAV: 1 ignored\n 2 F= -3 E0= -3.4D+01 d E = 2\n 3 F= -2 E0= -1');
    await writeFile(join(root, 'sinfo'), '#!/bin/sh\nexit 1\n', {mode: 0o700});
    await writeFile(join(root, 'squeue'), '#!/bin/sh\ncat "$SNAPSHOT"\n', {mode: 0o700});
    const snapshot = join(root,'queue.txt');
    const rows = (state: string, start: string, id = '14') => [id, state, 'slab relax | 2', 'materials', directory, start].join('\x1f');
    const run = async (data: string[]) => {
      await writeFile(snapshot, data.join('\n') + '\n');
      const result = execFileSync('/bin/bash', ['-c', inspection], { encoding: 'utf8', env: {
        ...process.env, PATH: root + ':' + process.env.PATH, SNAPSHOT: snapshot,
      } });
      return parseInspection(result).jobs!.sample;
    };
    const start = '2026-01-02T04:00:00';
    const [running, waiting] = await run([rows('RUNNING', start), rows('PENDING', start, '15')]);
    expect(running).toMatchObject({ id: '14', name: 'slab relax | 2', account: 'materials', directory,
      calculation: { software: 'VASP', basis: 'output', type: 'go', ediffg: -0.025, step: 2, energy: -34, convergence: 'reached' } });
    expect(waiting.calculation).toMatchObject({ basis: 'input', type: 'go' });
    expect(waiting.calculation?.convergence).toBeUndefined();
    expect(waiting.calculation?.step).toBeUndefined();
    const [stale] = await run([rows('RUNNING', '2026-01-03T00:00:00')]);
    expect(stale.calculation?.basis).toBe('input');
    expect(stale.calculation?.convergence).toBeUndefined();
    const shared = await run([rows('RUNNING', start), rows('RUNNING', start, '15')]);
    expect(shared.every(job => !job.calculation)).toBe(true);
    await writeFile(join(directory, 'OUTCAR'), output + 'aborting loop because EDIFF is reached\n');
    expect((await run([rows('RUNNING', start)]))[0].calculation?.convergence).toBe('unconfirmed');
    await writeFile(join(directory, 'OSZICAR'), ' 10 F= -3 E0= -2\n');
    expect((await run([rows('RUNNING', start)]))[0].calculation?.convergence).toBe('limit');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('MD, NEB and frequency jobs expose their own metrics and never inherit GO convergence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'chasey-types-'));
  try {
    const row = ['JOB', '123', 'RUNNING', 'job', '', directory, '2026-01-01T00:00:00', 'single'].join('\t');
    const read = async (input: string) => {
      await writeFile(join(directory, 'INCAR'), input);
      const result = execFileSync('python3', ['-I', 'scripts/cluster-job-details.py'], { input: row, encoding: 'utf8' });
      return parseInspection('CHASEY_CLUSTER_V2\n' + row + '\nJOBS\t1\n' + result + 'RESULT\tSlurm\tyes\tnone\n').jobs!.sample[0];
    };
    await writeFile(join(directory, 'OUTCAR'), 'vasp.6.3\nexecuted on Linux date 2026.01.01 00:00:02\n  7 f/i=  1 THz 6 2PiTHz  33.4 cm-1\n');
    await writeFile(join(directory, 'OSZICAR'), ' 5 T= 300.0 E= -3 F= -4 E0= -5\n');
    expect((await read('IBRION=0;NSW=100')).calculation).toMatchObject({ type: 'md', temperature: 300, energy: -5 });
    expect((await read('IBRION=2;IMAGES=5;SPRING=-5;NSW=50')).calculation).toMatchObject({ type: 'neb', images: 5 });
    const frequency = (await read('IBRION=5;NSW=1')).calculation;
    expect(frequency).toMatchObject({ type: 'frequency', mode: 7 });
    expect(frequency?.convergence).toBeUndefined();
    expect((await read('IBRION=-1;NSW=0')).calculation?.type).toBe('static');
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('GO reports the last complete force frame for mobile atoms and distinguishes a low force from VASP convergence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'chasey-forces-'));
  const jobRow = ['JOB', '42', 'RUNNING', 'go', '', directory, '2025-01-01T00:00:00', 'single'].join('\t');
  const read = () => {
    const raw = execFileSync('python3', ['-I', 'scripts/cluster-job-details.py'], { input: jobRow, encoding: 'utf8' });
    return parseInspection('CHASEY_CLUSTER_V2\n' + jobRow + '\nJOBS\t1\n' + raw + 'RESULT\tSlurm\tyes\tnone\n').jobs!.sample[0].calculation!;
  };
  const poscar = 'Cu H\n1.0\n3 0 0\n0 3 0\n0 0 3\nCu H\n1 1\nSelective dynamics\nDirect\n0 0 0 F F F\n0 0 1 T T T\n';
  const stamp = 'vasp.6.4\nexecuted on Linux date 2025.01.01 00:00:01\n';
  const header = ' POSITION                                       TOTAL-FORCE (eV/Angst)\n -----------------------------\n';
  const completed = header + '0 0 0 9 0 0\n0 0 1 0.03 -0.04 0\n -----------------------------\n';
  try {
    await writeFile(join(directory, 'POSCAR'), poscar);
    await writeFile(join(directory, 'INCAR'), 'IBRION=2;NSW=40;EDIFFG=-0.06\n');
    await writeFile(join(directory, 'OUTCAR'), stamp + completed + header + '0 0 0 14 0 0\n');
    expect(read()).toMatchObject({ type: 'go', basis: 'output', ediffg: -0.06, convergence: 'unconfirmed' });
    expect(read().maxForce).toBeCloseTo(0.05);
    await writeFile(join(directory, 'INCAR'), 'IBRION=2;NSW=40;EDIFFG=0.003\n');
    expect(read().ediffg).toBe(0.003);
    await writeFile(join(directory, 'POSCAR'), poscar.replace('T T T', 'F T T'));
    expect(read().maxForce).toBeUndefined();
    await rm(join(directory, 'POSCAR'));
    expect(read().maxForce).toBeUndefined();
    await writeFile(join(directory, 'POSCAR'), poscar);
    await writeFile(join(directory, 'OUTCAR'), stamp.replace('2025.01.01', '2024.12.31') + completed);
    expect(read().maxForce).toBeUndefined();
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a Slurm refresh reads user-defined fields only for the assigned job instance and its current regular files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chasey-file-metrics-'));
  const directory = join(root, 'job'), output = join(directory, 'outputs');
  const submittedAt = '2025-01-01T00:00:00', start = '2025-01-01T00:10:00';
  const field = (id: string, file: string, selector: string, kind: 'text'|'number' = 'number'): TrackingProfile['fields'][number] => ({
    id, name:id, kind, unit:'', source: {file, format:file.endsWith('.json') ? 'json' : 'text', selector},
  });
  const profile: TrackingProfile = { id:'sweep', name:'参数扫描', metrics:[], fields:[
    field('gap', 'outputs/results.json', 'steps.0.gap'), field('phase', 'outputs/results.json', 'phase','text'),
    field('temp', 'slurm-%j.out', 'T'), field('status', 'slurm-%j.out', 'status','text'),
    field('absent', 'outputs/results.json', 'absent'), field('old', 'old.json', 'value'),
    field('missing','missing.json','value'), field('link','link.json','value'), field('linkDir','linked/results.json','value'),
  ] };
  const state = createInitialWorkspace();
  state.trackingTypes = [profile];
  state.jobMonitors = [{ host:'test-hpc', jobId:'14', submittedAt, typeId:'sweep', readings:[] }];
  const rules = fileRules(state, 'test-hpc');
  const python = execFileSync('python3',['-c','import sys; print(sys.executable)'],{encoding:'utf8'}).trim();
  const row = (id:string, status:string, submitted:string) => [id,status,'job','research',directory,start,submitted].join('\x1f');
  const run = (rows:string[]) => {
    const result = execFileSync('/bin/bash', ['-s'], { input:buildInspection(rules), encoding:'utf8',
      env:{ ...process.env, LC_ALL:'C', PATH:root+':'+process.env.PATH, TEST_PYTHON:python, TEST_QUEUE:rows.join('\n') } });
    return parseInspection(result,rules).jobs!.sample;
  };
  try {
    await mkdir(output,{recursive:true});
    // Older cluster clients can use an ASCII stdout under LC_ALL=C.
    await writeFile(join(root,'python3'), '#!/bin/sh\nexec "$TEST_PYTHON" -X utf8=0 "$@"\n', {mode:0o700});
    await writeFile(join(root,'squeue'), '#!/bin/sh\nprintf "%s\\n" "$TEST_QUEUE"\n', {mode:0o700});
    await writeFile(join(output,'results.json'), JSON.stringify({steps:[{gap:0}],phase:'加热'}));
    await writeFile(join(directory,'slurm-14.out'), 'T=200\nT=3.0D+02 K\nstatus: ready; ignored\nT=999');
    await writeFile(join(directory,'old.json'), '{"value":42}');
    await utimes(join(directory,'old.json'),1000,1000);
    await writeFile(join(root,'results.json'),'{"value":999}');
    await symlink(join(root,'results.json'),join(directory,'link.json'));
    await symlink(root,join(directory,'linked'));
    const [observed] = run([row('14','RUNNING',submittedAt)]);
    expect(observed.calculation).toBeUndefined();
    const readings = fileReadings(observed,profile);
    expect(readings).toMatchObject({gap:{value:0},phase:{value:'加热'},temp:{value:300},status:{value:'ready'}});
    for (const id of ['absent','old','missing','link','linkDir']) {
      expect(readings[id]?.issue).toEqual(expect.any(String));
      expect(readings[id]?.value).toBeUndefined();
    }
    const edited = structuredClone(profile);
    edited.fields[0].source!.selector = 'steps.1.gap';
    expect(fileReadings(observed,edited).gap).toBeUndefined();
    expect(fileReadings(observed,edited).temp?.value).toBe(300);
    expect(run([row('14','RUNNING','2025-01-01T00:01:00')])[0].files).toBeUndefined();
    expect(run([row('14','PENDING',submittedAt)])[0].files).toBeUndefined();
    expect(run([row('14','RUNNING',submittedAt),row('15','RUNNING',submittedAt)])[0].files).toBeUndefined();
  } finally { await rm(root,{recursive:true,force:true}); }
});
