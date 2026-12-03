import type { StructureResult } from './structure-types';
type Structure = NonNullable<StructureResult['structure']>;
type Vec = [number, number, number];

const dot = (u:Vec,v:Vec)=>u[0]*v[0]+u[1]*v[1]+u[2]*v[2];
const cross = (u:Vec,v:Vec):Vec=>[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
const length = (u:Vec)=>Math.hypot(...u);
const angle = (u:Vec,v:Vec)=>Math.acos(Math.max(-1,Math.min(1,dot(u,v)/(length(u)*length(v)))))*180/Math.PI;
const fixed = (n:number)=>n.toFixed(9).replace(/^-0\.000000000$/,'0.000000000');

/** Use the actual frame cell; VASP lattice vectors are rows, positions are in Å. */
export function frameCif(s:Structure, positions:Vec[], id:string) {
  const [a,b,c] = s.cell;
  const normals = [cross(b,c),cross(c,a),cross(a,b)];
  const det = dot(a,normals[0]);
  if (!Number.isFinite(det) || Math.abs(det) <= 1e-14*length(a)*length(b)*length(c)) throw Error('晶胞退化，无法导出 CIF。');
  if (positions.length !== s.symbols.length || !positions.length) throw Error('结构的元素和坐标数量不一致。');
  const lines = ['data_'+id.replace(/[^A-Za-z0-9_]/g,'_'),"_symmetry_space_group_name_H-M 'P 1'",'_symmetry_Int_Tables_number 1',
    '_cell_length_a '+fixed(length(a)), '_cell_length_b '+fixed(length(b)), '_cell_length_c '+fixed(length(c)),
    '_cell_angle_alpha '+fixed(angle(b,c)), '_cell_angle_beta '+fixed(angle(c,a)), '_cell_angle_gamma '+fixed(angle(a,b)),
    'loop_','_atom_site_label','_atom_site_type_symbol','_atom_site_fract_x','_atom_site_fract_y','_atom_site_fract_z'];
  const counts = new Map<string,number>();
  positions.forEach((p,i)=>{
    const symbol = s.symbols[i];
    if (!/^[A-Z][a-z]?$/.test(symbol) || !p.every(Number.isFinite)) throw Error('无法确认元素或原子坐标。');
    const index = (counts.get(symbol) ?? 0)+1;
    counts.set(symbol,index);
    const row = [symbol+index,symbol,...normals.map(n=>fixed(dot(p,n)/det))].join(' ');
    const flags = s.selective?.[i];
    lines.push(flags ? row+'  # VASP selective dynamics: '+flags.map(flag=>flag?'T':'F').join(' ') : row);
  });
  return lines.join('\n')+'\n';
}

export function displacedPositions(base:Vec[], vectors:Vec[], amplitude:number, phase:number) {
  if (base.length !== vectors.length) throw Error('模式向量与结构原子数不匹配。');
  const peak = vectors.reduce((max,v)=>Math.max(max,length(v)),0);
  if (!Number.isFinite(peak) || peak===0) throw Error('当前振动模式缺少有效位移。');
  const scale = amplitude*Math.sin(phase)/peak;
  return base.map((p,i):Vec=>[p[0]+scale*vectors[i][0],p[1]+scale*vectors[i][1],p[2]+scale*vectors[i][2]]);
}

export function vibrationXyz(s:Structure, vectors:Vec[], mode:StructureResult['modes'][number], amplitude:number, frames:number) {
  if (!Number.isInteger(frames) || frames<4 || frames>96 || !Number.isFinite(amplitude) || amplitude<0 || amplitude>2) throw Error('振动动画的振幅或帧数无效。');
  const chunks:string[] = [];
  for (let frame=0; frame<frames; frame++) {
    const positions = displacedPositions(s.cartesian,vectors,amplitude,2*Math.PI*frame/frames);
    chunks.push(String(s.symbols.length),'VASP mode='+mode.index+' frequency_cm-1='+mode.frequencyCm+' '+(mode.imaginary?'imaginary':'real')+' max_amplitude_A='+amplitude+' frame='+(frame+1)+'/'+frames+' Lattice="'+s.cell.flat().map(fixed).join(' ')+'" Properties=species:S:1:pos:R:3 pbc="T T T"');
    positions.forEach((p,i)=>chunks.push(s.symbols[i]+' '+p.map(fixed).join(' ')));
  }
  return chunks.join('\n')+'\n';
}
