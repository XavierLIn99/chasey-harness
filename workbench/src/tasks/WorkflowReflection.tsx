import { ui } from './interface-language';
import { useState } from 'react';
import type { DreamReflection } from './workflow-dreams';
import type { WorkflowEvidence, WorkflowKind } from './workflow-library';
import type { WorkflowRequest } from './WorkflowSources';

interface Props {
  request: WorkflowRequest;
  evidence: WorkflowEvidence[];
  kind: WorkflowKind;
  setBusy: (busy: boolean) => void;
  apply: (result: DreamReflection) => boolean;
}

export function WorkflowReflection({request, evidence, kind, setBusy, apply}: Props) {
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState('');
  const [proposal, setProposal] = useState<DreamReflection>();
  async function review() {
    setWorking(true); setBusy(true); setProblem(''); setProposal(undefined);
    try {
      const excerpts = evidence.map(item => ({
        role: item.source === 'literature' ? 'literature' : item.role ?? 'assistant',
        text: item.excerpt,
      }));
      setProposal(await request<DreamReflection>('v1/workflows/dreaming/reflect', {kind, excerpts}));
    } catch (e) { setProblem((e as Error).message); }
    finally { setWorking(false); setBusy(false); }
  }
  return <details className="wf-picked"><summary>{ui("用 Codex 复核所选依据")}</summary>
    <p className="wf-muted">{ui("点击后，通过本机登录的 Codex 将所选的")} {evidence.length} {ui("段原文发给模型，核对步骤、验收条件和尚待确认的问题。")}</p>
    <button type="button" className="button secondary" disabled={!evidence.length || working} onClick={() => void review()}>
      {working ? ui("Codex 正在核对…") : ui("发送所选片段给 Codex")}
    </button>
    {problem && <p role="alert" className="notice amber">{problem}</p>}
    {proposal && <div><h3>{ui("复核建议")}</h3><p>{proposal.purpose}</p>
      {([['steps','建议步骤'],['checks','验收方法'],['questions','仍需确认']] as const).map(([key,label]) =>
        proposal[key].length > 0 && <div key={key}><strong>{label}</strong><ol>{proposal[key].map((s,i) => <li key={i}>{s}</li>)}</ol></div>)}
      <button type="button" className="button secondary" disabled={!proposal.steps.length && !proposal.checks.length && !proposal.purpose && !proposal.questions.length}
        onClick={() => { if (apply(proposal)) setProposal(undefined); }}>{ui("将建议加入编辑区")}</button>
    </div>}
  </details>;
}
