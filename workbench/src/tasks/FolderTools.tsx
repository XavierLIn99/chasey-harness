import { ui } from './interface-language';
import { readFileDraft, saveFileDraft } from './FileOrganizer';
import { adviceDraft, splitAdvice } from './file-plan';
import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { folderAdvicePrompt, type DirectoryListing, type FolderAdviceState } from './storage';
import { openLocalClient, type LocalSelection } from './LocalAssistant';
import { RichText } from '../plugin/RichText';

export type FolderAssistant = Pick<LocalSelection, 'id' | 'name' | 'state'>;

interface Props {
  host: string; onPlan: () => void;
  listing: DirectoryListing; saved: DirectoryListing[]; api: string; assistant: FolderAssistant;
  request: <T>(path: string, body?: unknown) => Promise<T>;
  tree: string; reading: boolean;
}

export function FolderTools({ listing, saved, api, request, assistant, tree, reading, host, onPlan }: Props) {
  const query = '?path=' + encodeURIComponent(listing.path);
  const endpoint = api + '/advice' + query;
  const [result, setResult] = useState<FolderAdviceState | null>(null), [busy, setBusy] = useState(false);
  const [error, setError] = useState(''), [note, setNote] = useState(''), [manual, setManual] = useState(false);
  const [answer, setAnswer] = useState('');
  const name = assistant.name;
  const running = result?.running === true;
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const state = await request<FolderAdviceState>(endpoint);
        if (current) {
          setResult(state);
          if (state.running) timer = setTimeout(check, 1800);
        }
      } catch (e) { if (current) setError((e as Error).message); }
    }
    void check();
    return () => { current = false; clearTimeout(timer); };
  }, [endpoint, request, running]);

  async function submit() {
    setBusy(true); setError(''); setNote('');
    try {
      const state = await request<FolderAdviceState>(endpoint, { assistant: name, tree, ...(assistant.id !== 'codex' && { text: answer }) });
      setResult(state); setAnswer('');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function handoff() {
    setError(''); setNote(''); setManual(false);
    try { await navigator.clipboard.writeText(folderAdvicePrompt(tree)); }
    catch { setManual(true); setNote('请复制下方整理请求，粘贴到助手会话。'); return; }
    if ((assistant.id === 'claude' || assistant.id === 'harness') && assistant.state === 'installed') {
      try { await openLocalClient(assistant.id); }
      catch { setNote('请求已复制。请手动打开 ' + name + ' 并粘贴发送。'); return; }
    }
    setNote('请求已复制，请在 ' + name + ' 会话中粘贴并发送。');
  }
  const advice = splitAdvice(result?.advice?.text ?? '');
  const proposals = adviceDraft(advice.suggestions, host, listing, saved);
  return <section className="connection-card folder-tools"><div className="connection-icon"><Sparkles size={22}/></div><div>
      <h2>{ui("AI 整理建议")}</h2>
      {assistant.id === 'none' ? <p>{ui("需要整理建议时，可在「本机连接 → 本机助手」选择自己的助手。")}</p>
        : <p>{ui("将上方目录树中的名称和层级交给")} {name}{ui("，请它建议如何归类并解释理由。文件内容留在原处，整理方案由你决定是否执行。")}</p>}
      {assistant.id === 'codex'
        ? <button className="button lavender" disabled={busy || reading || result?.running} onClick={() => void submit()}><Sparkles size={14}/>{result?.running ? ui("Codex 正在分析…") : ui("用 Codex 生成建议")}</button>
        : assistant.id !== 'none' && <><button className="button lavender" disabled={reading} onClick={() => void handoff()}>{(assistant.id === 'claude' || assistant.id === 'harness') && assistant.state === 'installed' ? ui("复制请求并打开 ") + name : ui("复制给 ") + name}</button>
          {manual && <textarea readOnly aria-label={ui("整理请求")} value={folderAdvicePrompt(tree)}/>}
          <label>{ui("助手回复")}<textarea aria-label={ui("助手回复")} value={answer} onChange={e => setAnswer(e.target.value)} maxLength={80000} placeholder={ui("粘贴回复，保存到这个文件夹")}/></label>
          <button className="button secondary" disabled={!answer.trim() || busy || result?.running} onClick={() => void submit()}>{ui("保存建议")}</button></>}
      {note && <p role="status">{note}</p>}
      {(error || result?.error) && <p role="alert" className="notice amber">{error || result?.error}</p>}
      {result?.advice && <article className="folder-advice-result">
        <h3>{ui("已保存的建议")}</h3><p>{result.advice.assistant} · {new Date(result.advice.savedAt).toLocaleString()}{result.advice.tree !== tree && ui(" · 目录结构已变更")}</p>
        <RichText text={advice.text}/>
        {proposals.length > 0 && <button className="button lavender" onClick={() => {
          try {
            const current = readFileDraft();
            const keys = new Set(current.map(a => JSON.stringify([a.from.host, a.from.path, a.name])));
            const add = proposals.filter(a => !keys.has(JSON.stringify([a.from.host, a.from.path, a.name])));
            if (current.length + add.length > 100) throw new Error(ui("每份方案最多 100 项，请先整理已有草稿。"));
            saveFileDraft([...current, ...add]); onPlan();
          } catch (e) { setError((e as Error).message); }
        }}>{ui("把建议带入可编辑方案（")}{proposals.length} {ui("项）")}</button>}
      </article>}
    </div></section>;
}
