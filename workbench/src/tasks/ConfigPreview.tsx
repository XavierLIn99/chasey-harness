import { ui } from './interface-language';
import { useRef, useState } from 'react';
import { FileText } from 'lucide-react';

export function ConfigPreview() {
  const [preview, setPreview] = useState<{ name: string; text: string } | null>(null);
  const [error, setError] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const sequence = useRef(0);
  async function open(file: File) {
    const current = ++sequence.current;
    setError(''); setPreview(null);
    try {
      if (file.size > 1024 * 1024) throw new Error(ui("文件超过 1 MiB，请选择较小的文本配置文件。"));
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (text.includes('\u0000')) throw new Error(ui("请选择 UTF-8 文本文件。"));
      if (current === sequence.current) setPreview({ name: file.name, text });
    } catch (e) {
      if (current === sequence.current) setError(e instanceof TypeError ? ui("请选择 UTF-8 文本文件。") : (e as Error).message);
    }
  }
  return <section className="connection-card config-preview">
    <div className="connection-icon"><FileText size={24}/></div>
    <div><h2>{ui("查看配置文件")}</h2><p>{ui("选择本机上的文本文件，在这里查看原文。文件内容仅在当前页面显示。")}</p>
      <input ref={picker} hidden type="file" aria-label={ui("选择本地配置文件")} onChange={e => {
        const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (file) void open(file);
      }}/>
      <button className="button secondary" onClick={() => picker.current?.click()}>{ui("选择配置文件…")}</button>
      {error && <p role="alert">{error}</p>}
      {preview && <div className="config-text"><div><strong>{preview.name}</strong><button className="text-button" onClick={() => setPreview(null)}>{ui("关闭预览")}</button></div>
        <pre tabIndex={0} aria-label={ui("配置原文")}>{preview.text || ui("（空文件）")}</pre></div>}
    </div></section>;
}
