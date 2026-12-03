import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { z } from 'zod';
import { isHostAlias } from './ssh-config.js';
import { checkJobRefSchema } from './tracking-check.js';
import type { clusterRegistry } from './clusters.js';
import type { StructureResult } from '../src/tasks/structure-types.js';

const command = promisify(execFile);
const script = readFileSync(new URL('../scripts/structure-vasp.py', import.meta.url), 'utf8')
  .replace(/[^\x00-\x7f]/gu, ch=>'\\U'+ch.codePointAt(0)!.toString(16).padStart(8,'0'));
const shellQuote = (text:string) => "'" + text.replaceAll("'", "'\\''") + "'";
const fileNames = ['POSCAR', 'CONTCAR', 'XDATCAR', 'OUTCAR'] as const;
const files = z.partialRecord(z.enum(fileNames), z.string().max(8 * 1024 * 1024)).refine(
  obj => Object.keys(obj).length > 0 && Object.values(obj).reduce((sum,v)=>sum + Buffer.byteLength(v ?? ''),0) <= 8 * 1024 * 1024,
  '选择的文本总量超过 8 MiB，请从已收录的计算目录打开。');
const source = z.discriminatedUnion('kind', [
  checkJobRefSchema.extend({kind:z.literal('job')}),
  z.object({kind:z.literal('folder'),host:z.string().refine(isHostAlias),path:z.string().max(4096).startsWith('/').regex(/^[^\x00\r\n]+$/)}).strict(),
  z.object({kind:z.literal('files'),files}).strict(),
]);
const inputSchema = z.object({
  source, frame:z.string().max(64).regex(/^(POSCAR|CONTCAR|(?:XDATCAR|OUTCAR):(?:[1-9][0-9]*|last))$/).optional(),
  mode:z.number().int().min(1).max(12288).optional(),
}).strict().refine(v=>v.mode === undefined || !v.frame,'请选择结构帧或振动模式。');
type Registry = Pick<ReturnType<typeof clusterRegistry>,'list'|'connectionPath'>;
const vec = z.tuple([z.number().finite(),z.number().finite(),z.number().finite()]);
const structure = z.object({cell:z.tuple([vec,vec,vec]),symbols:z.array(z.string().regex(/^[A-Z][a-z]?$/)).min(1).max(4096),
  cartesian:z.array(vec).max(4096),selective:z.array(z.tuple([z.boolean(),z.boolean(),z.boolean()])).max(4096).optional()});
const resultSchema = z.object({
  frames:z.array(z.object({id:z.string().max(64),label:z.string().max(100)})).max(24004),
  modes:z.array(z.object({index:z.number().int().positive(),frequencyCm:z.number().finite().nonnegative(),imaginary:z.boolean()})).max(12288),
  selectedFrame:z.string().optional(),selectedMode:z.number().int().optional(),structure:structure.nullable(),
  vectors:z.array(vec).max(4096).optional(),warnings:z.array(z.string().max(360)).max(32),
}).refine(v=>!v.structure || (v.structure.symbols.length===v.structure.cartesian.length &&
  (!v.vectors || v.vectors.length===v.structure.symbols.length) && (!v.structure.selective || v.structure.selective.length===v.structure.symbols.length)));

export async function readStructure(input:unknown, clusters:Registry, saved:(host:string,path:string)=>Promise<boolean>):Promise<StructureResult> {
  const parsed = inputSchema.parse(input);
  const selected = parsed.source;
  let host = 'local';
  let args:Record<string,unknown> = {frame:parsed.frame,mode:parsed.mode};
  if (selected.kind === 'files') {
    args.files = selected.files;
  } else {
    host = selected.host;
    const row = host === 'local' ? undefined : (await clusters.list()).find(r=>r.id===host);
    if (host !== 'local' && (!row || row.paused)) throw Error('请先添加主机并启用监测。');
    if (selected.kind === 'folder') {
      if (!await saved(host,selected.path)) throw Error('请先在「文件夹」中读取这个计算目录。');
      args.directory = selected.path;
    } else {
      const job = row?.observation?.jobs?.sample.find(j=>j.id===selected.jobId && j.submittedAt===selected.submittedAt);
      if (row?.observation?.scheduler !== 'Slurm' || !job?.directory?.startsWith('/')) throw Error('作业快照已变化，请刷新作业或从已收录的计算目录打开。');
      args = {...args,directory:job.directory,job:{id:job.id,submittedAt:selected.submittedAt}};
    }
  }
  const remote = host !== 'local';
  const socket = remote ? clusters.connectionPath(host) : undefined;
  const python = 'python3 -I -c ' + shellQuote(script);
  const argv = remote ? [...(socket ? ['-S',socket] : []),'-T','-o','BatchMode=yes','-o','ConnectTimeout=8','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no','-o','ClearAllForwardings=yes',host,'bash -lc ' + shellQuote('exec '+python)] : ['-I','-c',script];
  const child = command(remote ? '/usr/bin/ssh' : '/usr/bin/python3',argv,{timeout:50000,maxBuffer:8 * 1024 * 1024,encoding:'utf8'});
  child.child.stdin?.on('error',()=>{ /* Reject using the process status below. */ });
  child.child.stdin?.end(JSON.stringify(args));
  let stdout:string;
  try { ({stdout} = await child); } catch { throw Error(remote ? '读取计算目录失败。请检查 SSH 登录和远端 Python 3。' : '结构读取失败，请检查 Python 3 或减小文件规模。'); }
  // A remote login shell may have emitted a banner before the worker response.
  const record = stdout.trimEnd().split('\n').at(-1);
  if (!record) throw Error('主机没有返回结构。');
  const result = JSON.parse(record);
  if (typeof result.error === 'string') throw Error(result.error.slice(0,360));
  return resultSchema.parse(result);
}
