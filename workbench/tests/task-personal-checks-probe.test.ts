import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { personalCheckSchema } from '../src/tasks/personal-checks';
import { inspectPersonalChecks } from '../task-server/local-tools-discovery';

const settings = { enabled: false, tools: [] };
const empty = { apps: { ovito: [], vesta: [] }, conda: [], python: [] };
let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'chasey-personal-checks-')); });
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

async function executable(name: string, lines: string[]) {
  const path = join(root, name);
  await writeFile(path, ['#!/bin/sh', ...lines, ''].join('\n'), { mode: 0o700 });
  return path;
}

it('inspects only the selected software without running it or checking a model or environment', async () => {
  const path = await executable('my-viewer', ['echo invoked >> "$0-calls"']);
  const candidates = { ...empty, conda: [path], python: [path] };
  const single = await inspectPersonalChecks([{id:'my-viewer',name:'晶体查看器',kind:'app',path}], settings, candidates);
  expect(single.items).toMatchObject([{ id:'my-viewer',status:'found',path }]);
  expect(single.pythonOptions).toBeUndefined();
  expect((await inspectPersonalChecks([], settings, candidates)).items).toEqual([]);
  await expect(readFile(path + '-calls')).rejects.toMatchObject({ code: 'ENOENT' });
  const known = await inspectPersonalChecks([{ id:'viewer',name:'VESTA',kind:'app',path }], settings, candidates);
  expect(known.items[0].status).toBe('unchecked');
});

it('groups module and interpreter checks by the chosen interpreter and keeps missing pinned paths separate', async () => {
  const path = await executable('python', [
    'echo "$5|$6" >> "$0-calls"',
    `echo '{"python":"3.12.0","modules":{"numpy":{"found":true,"version":"2.0"},"ase":{"found":false,"version":null}}}'`,
  ]);
  const missing = join(root, 'missing');
  const packagePath = root + '/./python';
  const interpreterPath = root + '//python';
  const items = [
    {id:'my-numpy',name:'数值工具',kind:'python' as const,module:'numpy',path:packagePath},
    {id:'my-python',name:'解释器',kind:'interpreter' as const,path:interpreterPath},
    {id:'my-ase',name:'ASE',kind:'python' as const,module:'ase',path},
    {id:'absent',name:'另一个环境',kind:'python' as const,module:'numpy',path:missing},
  ];
  const report = await inspectPersonalChecks(items, settings, empty);
  expect(report.items.map(item => item.status)).toEqual(['found','found','missing','unchecked']);
  expect(report.items.map(item => item.id)).toEqual(items.map(item => item.id));
  expect(report.items[0].message).toContain('2.0');
  expect(report.items[1].message).toContain('3.12.0');
  expect(report.items[0].path).toBe(packagePath);
  expect(report.items[1].path).toBe(interpreterPath);
  expect(report.items[3].path).toBe(missing);
  expect(await readFile(path + '-calls','utf8')).toBe('numpy|ase\n');
});

it('checks Conda only for a Conda entry, by version and without running Python', async () => {
  const path = await executable('conda', ['[ "$1" = --version ] && [ "$#" = 1 ] && echo "conda 24.9.2"']);
  const python = await executable('python',['echo invoked >> "$0-calls"']);
  const item = {id:'conda',name:'Conda',kind:'conda' as const};
  const candidates = {...empty, conda:[path], python:[python]};
  const report = await inspectPersonalChecks([item], settings, candidates);
  expect(report.items[0]).toMatchObject({status:'found',path});
  expect(report.items[0].message).toContain('24.9.2');
  const other = await inspectPersonalChecks([{...item, path:join(root,'missing')}], settings, candidates);
  expect(other.items[0].status).toBe('missing');
  await expect(readFile(python + '-calls')).rejects.toMatchObject({code:'ENOENT'});
});

it('requires a top-level import name for Python packages and an explicit path for unknown apps', () => {
  const check = (kind: string, fields = {}) => personalCheckSchema.safeParse({id:'mine',name:'My tool',kind,...fields}).success;
  expect(check('python')).toBe(false);
  expect(check('python',{module:'ase.io'})).toBe(false);
  expect(check('python',{module:'my_tool'})).toBe(true);
  expect(check('app')).toBe(false);
  expect(check('app',{name:'ovito'})).toBe(true);
  expect(check('app',{path:'./viewer'})).toBe(false);
  expect(check('interpreter',{module:'numpy'})).toBe(false);
});
