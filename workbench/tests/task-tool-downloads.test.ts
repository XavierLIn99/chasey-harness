// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ToolInstallReport } from '../src/tasks/tool-install';
import { toolDownloads } from '../task-server/tool-downloads';
import { compareToolVersions, toolInstallReports } from '../task-server/tool-install-reports';

const zip = Buffer.from('demo bytes for package verification');
const filename = 'sample-1-py3-none-any.whl';
const url = 'https://files.pythonhosted.org/packages/ab/cd/' + 'e'.repeat(60) + '/' + filename;
const artifact = { label:'wheel', fileName:filename, url, sha256:createHash('sha256').update(zip).digest('hex'), bytes:zip.length };
const report: ToolInstallReport = { id:'one', name:'示例', tool:'pypi', installed:{status:'missing',message:''}, release:{source:'PyPI', artifact}, platform:'darwin', arch:'arm64', checkedAt:'', comparison:'' };
let folder: string;
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(),'chasey-save-installer-')); });
afterEach(async () => { await rm(folder,{force:true,recursive:true}); });

it('writes a verified file, refuses a second copy and keeps the original', async () => {
  const http = vi.fn(async () => new Response(zip, {headers:{'content-length':String(zip.length)}}));
  const manager = toolDownloads(http);
  const job = await manager.start(report,folder);
  await vi.waitFor(()=>expect(manager.get(job.id)?.status).toBe('succeeded'));
  expect(await readFile(join(folder,filename))).toEqual(zip);
  await expect(manager.start(report,folder)).rejects.toThrow('同名');
  expect(http).toHaveBeenCalledTimes(1);
  expect(await readdir(folder)).toEqual([filename]);
});

it('never publishes incomplete or altered bytes', async () => {
  const manager = toolDownloads(async () => new Response(Buffer.alloc(zip.length)));
  const job = await manager.start(report,folder);
  await vi.waitFor(()=>expect(manager.get(job.id)?.status).toBe('failed'));
  await manager.stop();
  expect(await readdir(folder)).toEqual([]);
});

it('rechecks redirects and concurrent destination changes before publishing', async () => {
  const offsite = vi.fn(async () => new Response(null,{status:302,headers:{location:'https://example.org/ad'}}));
  const blocked = toolDownloads(offsite);
  const job = await blocked.start(report,folder);
  await vi.waitFor(()=>expect(blocked.get(job.id)?.status).toBe('failed'));
  expect(offsite).toHaveBeenCalledTimes(1);
  await blocked.stop();
  const manager = toolDownloads(async () => {
    await writeFile(join(folder,filename),'original');
    return new Response(zip);
  });
  const other = await manager.start(report,folder);
  await vi.waitFor(()=>expect(manager.get(other.id)?.status).toBe('failed'));
  expect(await readFile(join(folder,filename),'utf8')).toBe('original');
});

it('only resolves published tool types matching the chosen personal check', async () => {
  const resolve = vi.fn(async () => ({source:'本地测试'}));
  const reports = toolInstallReports(resolve);
  const item = { id:'a',name:'自定应用',kind:'app' as const,path:join(folder,'absent') };
  await expect(reports.inspect({tool:'pypi',checkId:'a',distribution:'z'},[item],{enabled:false,tools:[]})).rejects.toThrow('变更');
  expect(resolve).not.toHaveBeenCalled();
  const out = await reports.inspect({tool:'other',checkId:'a'},[item],{enabled:false,tools:[]});
  expect(out.installed.status).toBe('missing');
  expect(reports.get(out.id)).toEqual(out);
  expect(compareToolVersions({status:'found',message:'',version:'2.10.0'},'2.9')).toContain('高于');
});

it.skipIf(process.platform !== 'darwin')('checks the release from older VESTA bundles only when both program markers agree', async () => {
  const app = join(folder,'VESTA.app');
  const contents = join(app,'Contents');
  await mkdir(join(contents,'MacOS'),{recursive:true});
  const plist = '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>VESTA</string><key>CFBundleVersion</key><string>3.0</string></dict></plist>';
  await writeFile(join(contents,'Info.plist'),plist);
  const binary = join(contents,'MacOS','VESTA');
  const marks = (v: string) => 'Created by VESTA v%s\n\0' + v + '\0file format not supported by VESTA ver. 3.5.8.\n';
  await writeFile(binary,marks('3.5.8'),{mode:0o700});
  const reports = toolInstallReports(async () => ({ source:'VESTA', version:'3.5.8' }));
  const item = {id:'vesta',kind:'app' as const,name:'VESTA',path:app};
  const inspect = () => reports.inspect({tool:'vesta',checkId:'vesta'},[item],{enabled:false,tools:[]});
  expect((await inspect()).installed.version).toBe('3.5.8');
  await writeFile(binary,marks('3.4.1'));
  expect((await inspect()).installed.version).toBeUndefined();
});
