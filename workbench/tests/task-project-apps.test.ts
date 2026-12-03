// @vitest-environment node
import { execFile } from 'node:child_process';
import { access, chmod, copyFile, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createProjectAppManager } from '../task-server/project-apps';

const execute = promisify(execFile);
describe.skipIf(process.platform !== 'darwin')('project macOS applications', () => {
  let root: string, source: string, directory: string;
  let manager: ReturnType<typeof createProjectAppManager>;
  beforeEach(async () => {
    manager = createProjectAppManager();
    root = await mkdtemp(join(tmpdir(), 'chasey-app-copy-'));
    source = join(root,'我的 VESTA.app');
    directory = join(root,'目标 目录');
    await mkdir(join(source,'Contents','MacOS'),{recursive:true});
    await mkdir(join(source,'Contents','Resources'));
    await mkdir(directory);
    await writeFile(join(source,'Contents','Info.plist'), '<plist version="1.0"><dict><key>CFBundlePackageType</key><string>APPL</string><key>CFBundleExecutable</key><string>VESTA</string></dict></plist>');
    await writeFile(join(source,'Contents','MacOS','VESTA'),'#!/bin/sh\nexit 1\n',{mode:0o755});
    await writeFile(join(source,'Contents','Resources','resource.txt'),'initial data');
    await symlink('resource.txt',join(source,'Contents','Resources','alias'));
  });
  afterEach(async () => { await rm(root,{recursive:true,force:true}); });

  async function wait(id: string) {
    await expect.poll(() => manager.activeCount(),{timeout:8000}).toBe(0);
    return manager.get(id);
  }

  it('makes a read-only preview before copying a complete app and retains symbolic links and metadata', async () => {
    const resource = ['Contents','Resources','resource.txt'];
    await execute('/usr/bin/xattr',['-w','org.chasey.test','retained',join(source,...resource)]);
    const plan = await manager.preview({source,directory});
    const target = join(directory,basename(source));
    expect(plan).toMatchObject({name:'我的 VESTA.app'});
    expect(await readdir(directory)).toEqual([]);
    const run = await manager.start(plan.id);
    expect(run.status).toBe('running');
    expect((await manager.start(plan.id)).id).toBe(run.id);
    expect(await wait(run.id)).toMatchObject({status:'succeeded',target:plan.target});
    expect(await readdir(directory)).toEqual(['我的 VESTA.app']);
    expect(await readFile(join(target,...resource),'utf8')).toBe('initial data');
    expect(await readlink(join(target,'Contents/Resources/alias'))).toBe('resource.txt');
    expect((await execute('/usr/bin/xattr',['-p','org.chasey.test',join(target,...resource)])).stdout.trim()).toBe('retained');
    await access(join(target,'Contents/MacOS/VESTA'),1);
    await expect(manager.preview({source,directory})).rejects.toThrow('同名');
  });

  it('rechecks included files and never removes an unrelated existing target', async () => {
    const plan = await manager.preview({source,directory});
    await writeFile(join(source,'Contents/Resources/resource.txt'),'changed');
    await manager.start(plan.id);
    expect(await wait(plan.id)).toMatchObject({status:'failed'});
    expect(await readdir(directory)).toEqual([]);
    const again = await manager.preview({source,directory});
    await mkdir(again.target);
    await writeFile(join(again.target,'sentinel'),'keep');
    await manager.start(again.id);
    expect(await wait(again.id)).toMatchObject({status:'failed'});
    expect(await readFile(join(again.target,'sentinel'),'utf8')).toBe('keep');
  });

  it('preserves an existing code signature on the complete bundle', async () => {
    await copyFile('/usr/bin/true',join(source,'Contents/MacOS/VESTA'));
    await execute('/usr/bin/codesign',['--force','--sign','-','--identifier','org.chasey.test-viewer',source]);
    await execute('/usr/bin/codesign',['--verify','--strict',source]);
    const plan = await manager.preview({source,directory});
    await manager.start(plan.id);
    expect(await wait(plan.id)).toMatchObject({status:'succeeded'});
    await execute('/usr/bin/codesign',['--verify','--strict',plan.target]);
  });

  it('rejects alias nesting, changed destinations, dangling targets and invalid applications', async () => {
    const nested=join(root,'nested');
    await symlink(join(source,'Contents/Resources'),nested);
    await expect(manager.preview({source,directory:nested})).rejects.toThrow();
    await symlink(join(root,'missing'),join(directory,basename(source)));
    await expect(manager.preview({source,directory})).rejects.toThrow('同名');
    await rm(join(directory,basename(source)));
    const plan = await manager.preview({source,directory});
    await rename(directory,join(root,'previous folder'));
    await mkdir(directory);
    await manager.start(plan.id);
    expect(await wait(plan.id)).toMatchObject({status:'failed'});
    expect(await readdir(directory)).toEqual([]);
    await chmod(join(source,'Contents/MacOS/VESTA'),0o644);
    await expect(manager.preview({source,directory})).rejects.toThrow('主程序');
  });

  it('reserves one target when two previews are confirmed concurrently', async () => {
    const alias = join(root,'destination-alias');
    await symlink(directory,alias);
    const p = await manager.preview({source,directory});
    const q = await manager.preview({source,directory:alias});
    const results = await Promise.allSettled([manager.start(p.id),manager.start(q.id)]);
    expect(results.map(item=>item.status)).toEqual(['fulfilled','rejected']);
    expect(await wait(p.id)).toMatchObject({status:'succeeded'});
    expect(await readdir(directory)).toEqual([basename(source)]);
  });
});
