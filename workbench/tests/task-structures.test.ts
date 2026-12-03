// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, symlink, writeFile, rm, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readStructure } from '../task-server/structures';
import type { StructureFile } from '../src/tasks/structure-types';

const registry = { list:async()=>[],connectionPath:()=>undefined };
const files = (f:Partial<Record<StructureFile,string>>, selection:{frame?:string;mode?:number} = {}) =>
  readStructure({source:{kind:'files',files:f},...selection},registry,async()=>false);
const header = ['slab','1','2 0 0','0.5 2 0','0 0 5','H He','1 1'].join('\n');
const poscar = header + '\nSelective dynamics\nDirect\n0 0 0 F F F\n0.5 .25 .1 T T T\n';
const force = ' POSITION                                       TOTAL-FORCE (eV/Angst)\n -----\n0 0 0 0 0 0\n1 1 1 .1 .2 .3\n -----\n';
const cell = ' direct lattice vectors                  reciprocal lattice vectors\n2 0 0 .5 0 0\n0.5 2 0 0 .5 0\n0 0 5 0 0 .2\n';
const modes = (title:string,a:string,b:string)=>title+'\n -----\n 1 f/i= 0.77 THz  4.84 2PiTHz  25.0 cm-1   3.1 meV\n X Y Z dx dy dz\n 0 0 0 '+a+'\n 1.125 .5 .5 '+b+'\n';
const meta = 'vasp.6.4\n VRHFIN = H:\n POMASS = 1.0; ZVAL = 1\n VRHFIN = He:\n POMASS = 4.0; ZVAL = 2\n ions per type = 1 1\n NIONS = 2\n ISIF = 2\n';
const weighted = modes(' Eigenvectors and eigenvalues of the dynamical matrix','1 0 0','1 0 0');
const physical = modes(' Eigenvectors after division by SQRT(mass)','0.8 0 0','.4 0 0');

describe('scientific structure reader',()=>{
  it('preserves order, skew cells, selective flags, target volume and Cartesian component scaling',async()=>{
    const p = await files({POSCAR:poscar});
    expect(p.structure?.symbols).toEqual(['H','He']);
    expect(p.structure?.cartesian).toEqual([[0,0,0],[1.125,.5,.5]]);
    expect(p.structure?.selective).toEqual([[false,false,false],[true,true,true]]);
    const old = poscar.replace('H He\n','');
    expect((await files({POSCAR:old})).structure).toBeNull();
    expect((await files({POSCAR:old,OUTCAR:meta})).structure?.symbols).toEqual(['H','He']);
    expect((await files({POSCAR:old,OUTCAR:meta.replace('type = 1 1','type = 2')})).structure).toBeNull();
    const scaled = await files({CONTCAR:poscar.replace('\n1\n','\n2 3 4\n').replace('Direct','Cartesian')});
    expect(scaled.structure?.cell).toEqual([[4,0,0],[1,6,0],[0,0,20]]);
    expect(scaled.structure?.cartesian[1]).toEqual([1,.75,.4]);
    const volume = await files({POSCAR:poscar.replace('\n1\n','\n-160\n')});
    expect(volume.structure?.cell[0][0]).toBeCloseTo(4);
  });

  it('uses each trajectory frame’s own lattice and skips incomplete trailing frames',async()=>{
    const frame1 = header + '\nDirect configuration= 1\n0 0 0\n.5 .25 .1\n';
    const frame2 = header.replace('2 0 0','4 0 0') + '\nDirect configuration= 9\n0 0 0\n.5 .25 .1\n';
    const x = {XDATCAR:frame1+frame2+'Direct configuration= 10\n0 0 0\n'};
    const p = await files(x,{frame:'XDATCAR:2'});
    expect(p.frames.map(f=>f.id)).toEqual(['XDATCAR:1','XDATCAR:2']);
    expect(p.selectedFrame).toBe('XDATCAR:2');
    expect(p.structure?.cartesian[1]).toEqual([2.125,.5,.5]);
    await expect(files(x,{frame:'XDATCAR:3'})).rejects.toThrow('完整结构帧');
  });

  it('associates OUTCAR force frames with lattice changes and converts weighted modes exactly once',async()=>{
    const out = meta+cell+force+cell.replace('2 0 0 .5','3 0 0 .5')+force+weighted;
    const p = await files({OUTCAR:out},{frame:'OUTCAR:2'});
    expect(p.structure?.cell[0]).toEqual([3,0,0]);
    expect(p.frames.map(f=>f.id)).toEqual(['OUTCAR:1','OUTCAR:2']);
    const mode = await files({OUTCAR:out},{mode:1});
    expect(mode.modes).toEqual([{index:1,frequencyCm:25,imaginary:true}]);
    expect(mode.structure?.cartesian).toEqual([[0,0,0],[1.125,.5,.5]]);
    expect(mode.vectors).toEqual([[1,0,0],[.5,0,0]]);
    expect((await files({OUTCAR:out+physical},{mode:1})).vectors).toEqual([[.8,0,0],[.4,0,0]]);
    const broken = await files({OUTCAR:meta+cell+weighted.replace(' 1.125 .5 .5 1 0 0\n','')});
    expect(broken.modes).toEqual([]);
    expect((await files({OUTCAR:out.replace(/ POMASS[^\n]*\n/g,'')})).modes).toEqual([]);
  });

  it('accepts only listed folders, skips symlinks and does not read unregistered hosts',async()=>{
    const dir = await mkdtemp(join(tmpdir(),'chasey-structures-'));
    try {
      const ref = {source:{kind:'folder',host:'local',path:dir}};
      await writeFile(join(dir,'other'),poscar);
      await symlink(join(dir,'other'),join(dir,'CONTCAR'));
      await mkdir(join(dir,'OUTCAR'));
      await expect(readStructure(ref,registry,async()=>false)).rejects.toThrow('读取这个计算目录');
      const only = await readStructure(ref,registry,async()=>true);
      expect(only.frames).toEqual([]);
      expect(only.warnings.join(' ')).toContain('CONTCAR');
      await expect(readStructure({source:{kind:'folder',host:'absent',path:dir}},registry,async()=>true)).rejects.toThrow('添加主机');
    } finally {await rm(dir,{recursive:true,force:true});}
  });

  it('rechecks Slurm identity, shared directories and timestamps before live reads', async()=>{
    const dir = await mkdtemp(join(tmpdir(),'chasey-job-structures-'));
    try {
      const submitted = '2025-05-12T10:00:00', started = '2025-05-12T10:05:00';
      const fake = join(dir,'squeue');
      await writeFile(fake,'#!/bin/sh\ncat "$QUEUE_FIXTURE"\n',{mode:0o700});
      const listing = join(dir,'jobs');
      const row = (id:string) => [id,'RUNNING',dir,started,submitted].join('\x1f')+'\n';
      await writeFile(listing,row('42'));
      await writeFile(join(dir,'POSCAR'),poscar);
      await writeFile(join(dir,'CONTCAR'),poscar); await utimes(join(dir,'CONTCAR'),new Date('2020-01-01'),new Date('2020-01-01'));
      const py = promisify(execFile);
      const inspect = async (stamp:string) => {
        const proc = py('/usr/bin/python3',['-I','scripts/structure-vasp.py'],{encoding:'utf8',env:{...process.env,PATH:dir+':'+process.env.PATH,QUEUE_FIXTURE:listing}});
        proc.child.stdin!.end(JSON.stringify({directory:dir,job:{id:'42',submittedAt:stamp}}));
        return JSON.parse((await proc).stdout);
      };
      expect((await inspect(submitted)).frames).toEqual([{id:'POSCAR',label:'POSCAR'}]);
      expect((await inspect(started)).error).toContain('作业身份');
      await writeFile(listing,row('42')+row('43'));
      expect((await inspect(submitted)).error).toContain('独占');
    } finally {await rm(dir,{recursive:true,force:true});}
  });
});
