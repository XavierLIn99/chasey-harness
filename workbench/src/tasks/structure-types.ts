export type Vec3 = [number, number, number];
export type StructureFile = 'POSCAR' | 'CONTCAR' | 'XDATCAR' | 'OUTCAR';
export type StructureSource =
  | { kind:'job'; host:string; jobId:string; submittedAt:string }
  | { kind:'folder'; host:string; path:string }
  | { kind:'files'; files:Partial<Record<StructureFile,string>> };
export interface StructureInput { source:StructureSource; frame?:string; mode?:number }
export interface AtomicStructure {
  cell:[Vec3,Vec3,Vec3];
  symbols:string[];
  cartesian:Vec3[];
  selective?:[boolean,boolean,boolean][];
}
export interface StructureMode { index:number; frequencyCm:number; imaginary:boolean }
export interface StructureResult {
  frames:{id:string;label:string}[];
  modes:StructureMode[];
  selectedFrame?:string;
  selectedMode?:number;
  structure:AtomicStructure|null;
  vectors?:Vec3[];
  warnings:string[];
}
