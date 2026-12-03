import { ui } from './interface-language';
import { useState } from 'react';
import { Link2, KeyRound } from 'lucide-react';
import { modelServices, type ModelConnection, type ModelServiceId } from './modelServices';

type Request = <T>(path: string, body?: unknown) => Promise<T>;
export function AssistantConnections({ connections, update, request }: {
  connections: ModelConnection[] | null; update: (rows: ModelConnection[]) => void; request: Request;
}) {
  const [id, setId] = useState<ModelServiceId>('deepseek');
  const entry = connections?.find(r => r.id === id);
  const [model, setModel] = useState(entry?.model ?? ''), [key, setKey] = useState('');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  async function check() {
    try { const rows = await request<ModelConnection[]>('model-connections'); update(rows); setModel(rows.find(r => r.id === id)?.model ?? ''); setMessage(ui("协作接口已就绪。")); }
    catch { setMessage(ui("当前后台尚未提供协作接口。切换到新版后台后可再次检查。")); }
  }
  async function save(remove: boolean) {
    setBusy(true); setMessage('');
    try {
      const rows = await request<ModelConnection[]>(remove ? 'model-connections/remove' : 'model-connections',
        remove ? { id } : { id, model: model.trim(), ...(key.trim() && { key: key.trim() }) });
      update(rows); setKey(''); setModel(rows.find(r => r.id === id)?.model ?? '');
      setMessage(remove ? ui("已移除模型配置。") : ui("已保存，可在任务详情中使用。"));
    } catch (e) { setMessage((e as Error).message); } finally { setBusy(false); }
  }
  return <>
    <section className="connection-card assistant-connections"><div className="connection-icon"><Link2 size={23} /></div><div>
      <h2>{ui("用脚本访问任务")}</h2>
      <p>{ui("编写自己的程序时，可以通过任务 API 读取任务清单、保存草稿或提交拆解建议。")}</p>
      <details><summary>{ui("查看任务 API")}</summary>
        <pre>GET http://127.0.0.1:4320/api/v1/tasks</pre>
        <p>{ui("在列表地址后加 /任务编号 可读取详情。向详情地址后的 /drafts 提交包含 text 的 JSON 可保存草稿，向 /plans 提交包含 tasks 的 JSON 可保存拆解建议。")}</p>
      </details>
      <button className="button secondary" onClick={() => void check()}>{ui("检查接口")}</button>
    </div></section>
    <section className="connection-card assistant-connections"><div className="connection-icon"><KeyRound size={23} /></div><div>
      <h2>{ui("模型 API")}</h2><p>{ui("在任务详情里直接调用所选模型。密钥保存在本机当前账户的追追数据目录中。")}</p>
      <form onSubmit={e => { e.preventDefault(); if (connections) void save(false); }}><fieldset disabled={busy} className="ssh-fields">
        <label>{ui("模型服务")}<select value={id} onChange={e => { const next = e.target.value as ModelServiceId; setId(next); setModel(connections?.find(r => r.id === next)?.model ?? ''); setKey(''); setMessage(''); }}>
          {Object.entries(modelServices).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label>{ui("模型 ID")}<input disabled={!connections} required maxLength={180} value={model} placeholder={entry?.model || ui("服务商控制台中的模型 ID")} onChange={e => setModel(e.target.value)} /></label>
        <label>API Key<input disabled={!connections} type="password" autoComplete="off" required={!entry?.configured} value={key} placeholder={entry?.configured ? ui("已保存，留空可继续使用") : ui("输入此服务的密钥")} onChange={e => setKey(e.target.value)} /></label>
      </fieldset><div className="ssh-actions"><button className="button primary" disabled={busy || !connections}>{ui("保存模型连接")}</button>
        {entry?.configured && <button type="button" className="text-button" disabled={busy} onClick={() => void save(true)}>{ui("移除连接")}</button>}</div></form>
    </div></section>{message && <p role="status">{message}</p>}
  </>;
}

export function ModelActions({ connections, taskId, disabled, canPlan, request, onSaved }: {
  connections: ModelConnection[] | null; taskId: string; disabled: boolean; canPlan: boolean; request: Request; onSaved: () => void;
}) {
  const [choice, select] = useState(''), [instruction, setInstruction] = useState('');
  const [pending, setPending] = useState(false), [error, setError] = useState('');
  const available = connections?.filter(r => r.configured) ?? [];
  const id = available.find(r => r.id === choice)?.id ?? available[0]?.id;
  if (!id) return null;
  async function generate(mode: 'draft' | 'plan') {
    setPending(true); setError('');
    try { await request('models/generate', { taskId, id, instruction, mode }); onSaved(); }
    catch (e) { setError((e as Error).message); } finally { setPending(false); }
  }
  return <section className="inspector-section assistant-connections"><h3>{ui("使用模型 API")}</h3>
    <label>{ui("接收任务资料的模型")}<select disabled={pending} value={id} onChange={e => select(e.target.value)}>{available.map(r => <option key={r.id} value={r.id}>{modelServices[r.id]} · {r.model}</option>)}</select></label>
    <label>{ui("写作或拆解要求")}<textarea rows={2} maxLength={8000} value={instruction} onChange={e => setInstruction(e.target.value)} /></label>
    <div className="ssh-actions"><button className="button secondary" disabled={disabled || pending} onClick={() => void generate('draft')}>{ui("生成草稿")}</button>
      <button className="button secondary" disabled={disabled || pending || !canPlan} onClick={() => void generate('plan')}>{ui("生成拆解建议")}</button></div>
    {pending && <p role="status">{ui("正在等待所选模型…")}</p>}{error && <p role="alert">{error}</p>}
  </section>;
}
