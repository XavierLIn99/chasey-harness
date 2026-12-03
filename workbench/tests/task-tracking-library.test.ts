// @vitest-environment node
import { expect, test } from 'vitest';
import { createInitialWorkspace, validateWorkspace } from '../src/tasks/model';
import { editTrackingLibrary, fileReadings, profiles, rawProfiles, resolveProfile, ruleKey, TrackingConflictError,
  updateMonitor, type TrackingField, type TrackingProfile } from '../src/tasks/tracking';

const force: TrackingField = {id:'peak', name:'峰值', kind:'number', unit:'eV/Å',
  source:{file:'stats.json', format:'json', selector:'force.max'}};
const note: TrackingField = {id:'note', name:'备注', kind:'text', unit:''};
const custom: TrackingProfile = {id:'surface', name:'表面优化', metrics:['energy'], fields:[note], fieldRefs:['peak']};

test('types with shared fields use live definitions; old inline types retain their export shape', () => {
  const w = createInitialWorkspace();
  const legacy = {...custom, id:'legacy', name:'旧设置', fieldRefs:undefined};
  delete legacy.fieldRefs;
  w.trackingTypes = [legacy];
  expect(validateWorkspace(w).trackingTypes).toEqual([legacy]);
  expect(rawProfiles(w)).toEqual(profiles(w));

  editTrackingLibrary(w, {field:force, expected:null});
  const go = rawProfiles(w).find(p => p.id === 'go')!;
  w.trackingTypes.push({...go, fieldRefs:['peak']}, custom);
  const imported = validateWorkspace(JSON.parse(JSON.stringify(w)));
  expect(imported.trackingTypes).toEqual(w.trackingTypes);
  for (const id of ['go','surface']) {
    const runtime = profiles(imported).find(p => p.id === id)!;
    expect(runtime.fieldRefs).toBeUndefined();
    expect(runtime.fields.at(-1)).toEqual(force);
    expect(rawProfiles(imported).find(p => p.id === id)!.fieldRefs).toEqual(['peak']);
  }
  const job = {id:'1', state:'RUNNING', files:{profile:'surface', readings:{peak:{rule:ruleKey(force),value:0}}}};
  expect(fileReadings(job, resolveProfile(custom, [force]))).toEqual({peak:{value:0}});
  const edited = {...force, name:'新峰值', source:{...force.source!, selector:'summary.peak'}};
  editTrackingLibrary(imported, {field:edited, expected:force});
  for (const id of ['go','surface']) expect(profiles(imported).find(p => p.id === id)!.fields.at(-1)).toEqual(edited);
  expect(fileReadings(job, resolveProfile(custom, imported.trackingLibrary))).toEqual({});
  expect(() => editTrackingLibrary(imported, {field:force, expected:force})).toThrow(TrackingConflictError);
  expect(() => editTrackingLibrary(imported, {remove:'peak', expected:edited})).toThrow(TrackingConflictError);
  expect(imported.trackingLibrary).toEqual([edited]);
  imported.trackingTypes = [legacy];
  editTrackingLibrary(imported, {remove:'peak', expected:edited});
  expect(imported.trackingLibrary).toEqual([]);
});

test('workspace import rejects duplicate, conflicting, and unresolved references', () => {
  const w = createInitialWorkspace();
  w.trackingLibrary = [force];
  expect(() => validateWorkspace({...w, trackingLibrary:[force, force]})).toThrow();
  for (const invalid of [
    {...custom, fieldRefs:['missing']},
    {...custom, fieldRefs:['peak','peak']},
    {...custom, fields:[force]},
    {...custom, fields:[], fieldRefs:['energy']},
    {...custom, fields:Array.from({length:32}, (_,i)=>({...note,id:'note'+i}))},
  ]) expect(() => validateWorkspace({...w, trackingTypes:[invalid]})).toThrow();
  expect(() => resolveProfile(custom, [])).toThrow(/不存在/);
});

test('existing manual readings protect the value type, units, source, and membership of reused fields', () => {
  const w = createInitialWorkspace();
  const manual:TrackingField = {id:'pressure', name:'压力', kind:'number', unit:'GPa'};
  w.trackingLibrary = [manual];
  w.trackingTypes = [{...custom, fieldRefs:['pressure']}];
  const ref = {host:'hpc', jobId:'12', submittedAt:'2026-01-01T02:03:04'};
  updateMonitor(w, {...ref, typeId:'surface', values:{pressure:0}});
  const exported = validateWorkspace(w);
  for (const incompatible of [{...manual, unit:'Pa'}, {...manual, kind:'text' as const}, {...manual, source:force.source}]) {
    expect(() => editTrackingLibrary(w, {field:incompatible})).toThrow(TrackingConflictError);
    expect(w.trackingLibrary).toEqual([manual]);
  }
  expect(() => validateWorkspace({...exported, trackingTypes:[{...custom, fieldRefs:[]}]})).toThrow(/已记录/);
  editTrackingLibrary(w, {field:{...manual, name:'记录压力'}});
  expect(w.jobMonitors).toEqual(exported.jobMonitors);
  updateMonitor(w, {...ref,values:{pressure:null}});
  editTrackingLibrary(w, {field:{...manual,unit:'Pa'}});
  expect(validateWorkspace(w).trackingLibrary?.[0].unit).toBe('Pa');
});
