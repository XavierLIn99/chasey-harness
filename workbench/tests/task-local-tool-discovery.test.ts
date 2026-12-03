import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { discoverLocalTools } from '../task-server/local-tools-discovery';
import { localToolDiscoveryInputSchema, type LocalToolDiscoveryItem } from '../src/tasks/local-tool-discovery';
import type { LocalToolsState } from '../src/tasks/local-tools';

let root: string;
const empty = {enabled:false, tools:[]};
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'chasey-local-discovery-')); });
afterEach(async () => { await rm(root, {force:true, recursive:true}); });
const candidates = () => ({ apps:{ovito:[] as string[],vesta:[] as string[]}, python:[] as string[], envDirectories:[] as string[] });
const keys = (items:LocalToolDiscoveryItem[]) => Object.fromEntries(items.map(item => [item.key, item]));

async function interpreter(name: string, packages: string[]) {
  const path = join(root, name, 'bin', 'python');
  const modules = Object.fromEntries(['ase', 'pymatgen'].map(key => [key, {
    found:packages.includes(key), version:packages.includes(key) ? '1.2.3' : null,
  }]));
  await mkdir(dirname(path), {recursive:true});
  await writeFile(path, '#!/bin/sh\necho probe >> "$0-probes"\necho \'' +
    JSON.stringify({python:'3.11.8',modules}) + "\'\n", {mode:0o700});
  return path;
}

async function appBundle(filename: string, executable: string) {
  const path = join(root, filename);
  await mkdir(join(path, 'Contents/MacOS'), { recursive:true });
  await writeFile(join(path, 'Contents/Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>${executable}</string></dict></plist>`);
  await writeFile(join(path, 'Contents/MacOS', executable), '#!/bin/sh\nexit 1\n', { mode:0o700 });
  return path;
}

it('checks all four entries while sharing is off, without starting applications or changing settings', async () => {
  const ovito = process.platform === 'darwin' ? await appBundle('Ovito.app','ovito') : join(root,'ovito');
  if (process.platform !== 'darwin') await writeFile(ovito, '#!/bin/sh\nexit 1\n', {mode:0o700});
  const py = await interpreter('base', ['ase']);
  const secondName = join(dirname(py), 'python3');
  await symlink(py, secondName);
  const locations = candidates();
  locations.apps.ovito = [ovito]; locations.python = [py, secondName];
  const result = await discoverLocalTools(empty, {}, locations);
  const rows = keys(result.items);
  expect(result.items.map(i => i.key)).toEqual(['ovito','vesta','ase','pymatgen']);
  expect(rows.ovito).toMatchObject({status:'found',path:ovito});
  expect(rows.vesta.status).toBe('missing');
  expect(rows.ase).toMatchObject({status:'found',path:py,module:'ase'});
  expect(rows.pymatgen).toMatchObject({status:'missing',path:py});
  expect(result.pythonOptions?.map(option => option.path)).toEqual([py]);
  expect(await readFile(py+'-probes','utf8')).toBe('probe\n');
  expect(empty).toEqual({enabled:false,tools:[]});
});

it('honors per-tool configuration and only checks the explicitly chosen interpreter or app location', async () => {
  const first = await interpreter('first', ['ase']);
  const other = await interpreter('second', ['ase','pymatgen']);
  const registered = join(root,'VESTA');
  await writeFile(registered, '#!/bin/sh\nexit 1\n', {mode:0o700});
  const state:LocalToolsState = {enabled:false,tools:[
    {kind:'app',id:'custom-viewer',name:'VESTA',path:registered},
    {kind:'python',id:'one',name:'ASE',module:'ase',path:first},
    {kind:'python',id:'two',name:'pymatgen',module:'pymatgen',path:other},
  ]};
  const automatic = keys((await discoverLocalTools(state,{},candidates())).items);
  expect(automatic.ase.path).toBe(first);
  expect(automatic.pymatgen.path).toBe(other);
  expect(automatic.vesta.path).toBe(registered);
  const vesta = join(root,'missing.app');
  const manual = keys((await discoverLocalTools(state,{pythonPath:first,appPaths:{vesta}},candidates())).items);
  expect(manual.pymatgen).toMatchObject({path:first,status:'missing'});
  expect(manual.vesta).toMatchObject({path:vesta,status:'missing'});
  expect(await readFile(other+'-probes','utf8')).toBe('probe\n');
});

it('reports unavailable and failed interpreters separately from a missing module', async () => {
  const locations = candidates();
  const absent = keys((await discoverLocalTools(empty,{},locations)).items);
  expect(absent.ase.status).toBe('unchecked');
  const py = await interpreter('valid', []);
  const broken = join(root, 'broken-python');
  await writeFile(broken, '#!/bin/sh\nexit 1\n', {mode:0o700});
  locations.python = [py, broken];
  const mixed=keys((await discoverLocalTools(empty,{},locations)).items);
  expect(mixed.ase.status).toBe('unchecked');
  const unusable=keys((await discoverLocalTools(empty,{pythonPath:broken},locations)).items);
  expect(unusable.ase).toMatchObject({status:'unchecked',path:broken});
});

it('rejects unrelated executables and checks the actual app identity even when the bundle was renamed', async () => {
  const unrelated = join(root,'true');
  await writeFile(unrelated,'#!/bin/sh\nexit 0\n',{mode:0o700});
  const misleading = await appBundle('Ovito.app','Preview');
  const locations = candidates();
  const selected = {appPaths:{ovito:misleading,vesta:unrelated}};
  const manual = keys((await discoverLocalTools(empty,selected,locations)).items);
  expect(manual.ovito).toMatchObject({status:'unchecked',path:misleading});
  expect(manual.vesta).toMatchObject({status:'unchecked',path:unrelated});
  expect(manual.vesta.message).toContain('无法确认为 VESTA');
  if (process.platform === 'darwin') {
    const renamed = await appBundle('MyViewer.app','VESTA');
    const valid = keys((await discoverLocalTools(empty,{appPaths:{vesta:renamed}},locations)).items);
    expect(valid.vesta).toMatchObject({status:'found',path:renamed});
  }
});

it('lists separate environments linking to the same Python binary and keeps their paths distinct', async () => {
  const base=await interpreter('base', ['ase']);
  const second=join(root,'envs','analysis','bin','python');
  await mkdir(dirname(second),{recursive:true});
  await symlink(base, second);
  const locations=candidates();locations.python=[base];locations.envDirectories=[join(root,'envs')];
  const result=await discoverLocalTools(empty, {pythonPath:second}, locations);
  expect(result.pythonOptions).toEqual([{label:'analysis',path:second},{label:'base',path:base}]);
  expect(keys(result.items).ase.path).toBe(second);
  await expect(readFile(base+'-probes')).rejects.toMatchObject({code:'ENOENT'});
});

it('accepts only absolute paths for the predefined applications and the Python interpreter', () => {
  expect(localToolDiscoveryInputSchema.safeParse({pythonPath:'python3'}).success).toBe(false);
  expect(localToolDiscoveryInputSchema.safeParse({appPaths:{other:'/tmp/viewer'}}).success).toBe(false);
  expect(localToolDiscoveryInputSchema.safeParse({command:'uname'}).success).toBe(false);
});
