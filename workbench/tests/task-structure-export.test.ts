// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { frameCif, displacedPositions, vibrationXyz } from '../src/tasks/structure-export';
import type { AtomicStructure, Vec3 } from '../src/tasks/structure-types';
import { createStructureDownloads } from '../task-server/structure-downloads';

const structure:AtomicStructure = {
  symbols:['Si','Si'],cell:[[2,0,0],[1,3,0],[.5,1,4]],cartesian:[[0,0,0],[1.125,1.75,1]],
  selective:[[false,false,false],[true,true,true]],
};
const vectors:Vec3[]=[[0,0,0],[0,-2,0]];

describe('scientific exports',()=>{
  it('converts the displayed Cartesian positions back to the selected nonorthogonal frame cell',()=>{
    const cif=frameCif(structure,structure.cartesian,'step 4');
    expect(cif).toContain('data_step_4');
    expect(cif).toContain('_cell_angle_gamma 71.565051177');
    expect(cif).toContain('Si2 Si 0.250000000 0.500000000 0.250000000  # VASP selective dynamics: T T T');
    expect(cif).toContain('Si1 Si 0.000000000 0.000000000 0.000000000  # VASP selective dynamics: F F F');
  });
  it('exports an entire vibration cycle with the reference, sign, displacement magnitude and imaginary label',()=>{
    const original=structuredClone(structure.cartesian);
    const mode={index:2,frequencyCm:25,imaginary:true};
    const out=vibrationXyz(structure,vectors,mode,.25,4).trimEnd().split('\n');
    expect(out).toHaveLength(16);
    expect(out[1]).toContain('mode=2 frequency_cm-1=25 imaginary max_amplitude_A=0.25 frame=1/4');
    expect(out[7]).toBe('Si 1.125000000 1.500000000 1.000000000');
    expect(out[15]).toBe('Si 1.125000000 2.000000000 1.000000000');
    expect(out[2]).toBe(out[6]);
    expect(displacedPositions(original,vectors,.25,Math.PI/2)[1]).toEqual([1.125,1.5,1]);
    expect(structure.cartesian).toEqual(original);
    expect(()=>displacedPositions(original,[[0,0,0],[0,0,0]],.1,0)).toThrow();
  });
  it('stages a bounded same-origin native download with an expiring opaque identifier',()=>{
    vi.useFakeTimers();
    try {
      const store=createStructureDownloads();
      const text=frameCif(structure,structure.cartesian,'step');
      const {url}=store.stage({name:'frame-2.cif',text});
      expect(url).toMatch(/^\/api\/v1\/structures\/exports\/[a-f0-9-]+$/);
      const id=url.split('/').at(-1)!;
      expect(store.get(id)).toMatchObject({name:'frame-2.cif',text});
      expect(()=>store.stage({name:'../../notes.cif',text})).toThrow();
      expect(()=>store.stage({name:'notes.xyz',text})).toThrow();
      vi.advanceTimersByTime(5*60_000);
      expect(store.get(id)).toBeUndefined();
    } finally {vi.useRealTimers();}
  });
});
