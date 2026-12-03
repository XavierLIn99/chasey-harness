import { useState, type FormEvent } from 'react';
import { emptyField, FieldEditor } from './MonitoringFieldEditor';
import type { TrackingSave } from './TrackingEditor';
import type { TrackingField, TrackingProfile } from './tracking';

interface LibraryProps {
  fields:TrackingField[];
  profiles:TrackingProfile[];
  save:TrackingSave;
}

function LibraryForm({initial,usedBy,save,finished}:{
  initial?:TrackingField; usedBy:string[]; save:TrackingSave; finished:(id:string|null)=>void;
}) {
  const [original] = useState(initial ?? null);
  const [field,setField] = useState<TrackingField>(()=>structuredClone(initial ?? emptyField()));
  const [busy,setBusy] = useState(false);
  const [removing,setRemoving] = useState(false);
  const [error,setError] = useState('');
  async function submit(event:FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try { await save('library',{field,expected:original}); finished(field.id); }
    catch (e) { setError((e as Error).message); }
    finally {setBusy(false);}
  }
  async function remove() {
    if (!original || usedBy.length) return;
    setBusy(true); setError('');
    try { await save('library',{remove:original.id,expected:original}); finished(null); }
    catch (e) { setError((e as Error).message); }
    finally {setBusy(false);}
  }
  return <form onSubmit={submit}><fieldset disabled={busy} className="monitor-form">
    <FieldEditor value={field} existing={!!original} change={patch=>setField({...field,...patch})}/>
    {usedBy.length>0 && <p className="monitor-field-hint">使用此项的类型　{usedBy.join('、')}。保存后这些类型会一起采用新定义。</p>}
    <div className="ssh-actions">
      <button className="button primary">{busy?'处理中…':usedBy.length?'保存并更新 '+usedBy.length+' 个类型':'保存到监测项库'}</button>
      {original && !usedBy.length && !removing && <button type="button" className="text-button" onClick={()=>setRemoving(true)}>移除共享项</button>}
      {removing && <><span>移除「{original?.name}」？</span>
        <button type="button" className="button secondary" onClick={()=>void remove()}>确认移除</button>
        <button type="button" className="text-button" onClick={()=>setRemoving(false)}>取消</button></>}
    </div>
    {error && <p role="alert" className="notice amber">{error}</p>}
  </fieldset></form>;
}

export function TrackingLibrary({fields,profiles,save}:LibraryProps) {
  const [selected,setSelected] = useState<string|null>(()=>fields[0]?.id ?? null);
  const [epoch,setEpoch] = useState(0);
  const [message,setMessage] = useState('');
  const target=fields.find(f=>f.id===selected);
  function choose(id:string|null) {setSelected(id);setMessage('');setEpoch(n=>n+1);}
  return <details className="monitor-library"><summary>管理监测项库</summary>
    <p>在这里保存可重复使用的字段，再到各个任务类型里勾选组合。</p>
    <div className="ssh-actions monitor-switch">
      {fields.length>0 && <label>共享项<select aria-label="编辑共享监测项" value={selected??''} onChange={e=>choose(e.target.value)}>
        {!target && <option value="">{selected===''?'新共享监测项':'选择监测项'}</option>}
        {fields.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select></label>}
      <button className="button secondary" onClick={()=>choose('')}>新建共享监测项</button>
    </div>
    {(target || selected==='') && <LibraryForm key={String(selected)+':'+epoch} initial={target}
      usedBy={profiles.filter(p=>target && p.fieldRefs?.includes(target.id)).map(p=>p.name)} save={save}
      finished={id=>{choose(id);setMessage(id?'共享监测项已保存。':'已从监测项库移除。');}}/>}
    {message && <p role="status">{message}</p>}
  </details>;
}
