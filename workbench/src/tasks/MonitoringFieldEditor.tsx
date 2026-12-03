import type { FileSource, TrackingField } from './tracking';

export const blankId = (prefix: string) => prefix + '_' + crypto.randomUUID().slice(0, 8);
export const emptyField = (): TrackingField => ({ id:blankId('field'), name:'', kind:'number', unit:'', source:emptySource() });
const emptySource = (): FileSource => ({ file:'', format:'json', selector:'' });

export function FieldEditor({ value:f, existing, change, remove, share }: {
  value: TrackingField; existing:boolean; change:(patch:Partial<TrackingField>)=>void; remove?:()=>void; share?:()=>void;
}) {
  const source = f.source;
  function changeSource(patch: Partial<FileSource>) {
    change({ source:{ ...emptySource(), ...source, ...patch } });
  }
  return <fieldset className="monitor-field">
    <legend>{f.name.trim() || '新监测项'}</legend>
    <div className="monitor-grid">
      <label>监测项名称<input required maxLength={80} placeholder="例如 带隙" value={f.name} onChange={e=>change({name:e.target.value})}/></label>
      <label>读取方式<select aria-label="读取方式" value={source?.format ?? 'manual'} onChange={e=>{
        if (e.target.value === 'manual') change({ source:undefined });
        else changeSource({ format:e.target.value as FileSource['format'] });
      }}>
        <option value="json">读取 JSON 字段</option><option value="text">读取文本字段</option><option value="manual">手动填写或由脚本更新</option>
      </select></label>
    </div>
    {source && <>
      <div className="monitor-grid">
        <label>输出文件<input required maxLength={240} value={source.file} placeholder={source.format==='json'?'results/summary.json':'run.log'}
          onChange={e=>changeSource({file:e.target.value})}/></label>
        <label>{source.format==='json'?'JSON 字段路径':'文本字段名'}<input required maxLength={100} value={source.selector}
          placeholder={source.format==='json'?'electronic.band_gap':'band_gap'} onChange={e=>changeSource({selector:e.target.value})}/></label>
      </div>
      <p className="monitor-field-hint">{source.format==='json'
        ? <>例如 <code>{'{"electronic":{"band_gap":1.2}}'}</code> 的字段路径是 <code>electronic.band_gap</code>。</>
        : <>例如 <code>band_gap = 1.2 eV</code> 填 <code>band_gap</code>。每次取最近一条带有该字段、且已换行的记录。</>}
      </p>
    </>}
    <div className="monitor-grid">
      <label>值类型<select aria-label="值类型" value={f.kind} onChange={e=>change({kind:e.target.value as TrackingField['kind']})}>
        <option value="number">数值</option><option value="text">文本</option></select></label>
      <label>单位（选填）<input maxLength={32} value={f.unit} placeholder="例如 eV" onChange={e=>change({unit:e.target.value})}/></label>
    </div>
    <div className="monitor-field-footer"><details className="monitor-key"><summary>接口标识</summary>
      <label>字段标识<input required disabled={existing} value={f.id} onChange={e=>change({id:e.target.value})}/></label></details>
      <div className="ssh-actions">{share && <button type="button" className="text-button" onClick={share}>加入监测项库</button>}
      {remove && <button type="button" className="text-button" onClick={remove}>移出此项</button>}</div></div>
  </fieldset>;
}

