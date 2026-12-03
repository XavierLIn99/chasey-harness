import { ui } from './interface-language';
import { useId, useState, type FormEvent } from 'react';
import { Check, Copy } from 'lucide-react';
import { clusterLabel, type SshHostList } from './clusters';
import { buildSshSetup, type SshSetupFields } from './sshSetup';

const openConfig = '(umask 077 && mkdir -p ~/.ssh && touch ~/.ssh/config) && open -a TextEdit ~/.ssh/config';
const blank: SshSetupFields = { alias: '', hostname: '', user: '', port: '', identityFile: '' };

function CopyText({ text, label }: { text: string; label: string }) {
  const [status, setStatus] = useState('');
  async function copy() {
    try { await navigator.clipboard.writeText(text); setStatus(ui("已复制")); }
    catch { setStatus(ui("请选中上方文字，按 ⌘C 复制。")); }
  }
  return <div className="ssh-copy"><pre tabIndex={0}>{text}</pre>
    <button type="button" className="text-button" onClick={() => void copy()}><Copy size={13} />{label}</button>
    {status && <small role="status">{status}</small>}
  </div>;
}

interface Props {
  readHosts: () => Promise<SshHostList>;
  addHost: (alias: string) => Promise<void>;
  showHost: (alias: string) => void;
}

export function SshSetupGuide({ readHosts, addHost, showHost }: Props) {
  const [fields, setFields] = useState(blank);
  const [preview, setPreview] = useState<ReturnType<typeof buildSshSetup> | null>(null);
  const [existing, setExisting] = useState('');
  const [added, setAdded] = useState('');
  const [includes, setIncludes] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const heading = useId();
  function change(key: keyof SshSetupFields, value: string) {
    setFields(current => ({ ...current, [key]: value })); setError('');
  }
  async function prepare(event: FormEvent) {
    event.preventDefault(); setError(''); setWorking(true);
    try {
      const draft = buildSshSetup(fields);
      let hosts: SshHostList;
      try { hosts = await readHosts(); }
      catch (e) {
        // Older local services report a missing first-time config through this message.
        if ((e as Error).message !== '本机没有找到 ~/.ssh/config。') throw e;
        hosts = { aliases: [], includes: false };
      }
      setExisting(hosts.aliases.find(name => name.toLowerCase() === draft.alias.toLowerCase()) ?? '');
      setIncludes(hosts.includes); setPreview(draft);
    } catch (e) { setError((e as Error).message); }
    finally { setWorking(false); }
  }
  async function importHost() {
    if (!preview) return;
    setError(''); setWorking(true);
    try {
      const { aliases } = await readHosts();
      const alias = aliases.find(name => name.toLowerCase() === preview.alias.toLowerCase());
      if (!alias) throw new Error(ui("还没有读到别名 ") + preview.alias + ui("。请确认配置已保存在 ~/.ssh/config，再试一次。"));
      await addHost(alias); setAdded(alias);
    } catch (e) { setError((e as Error).message); }
    finally { setWorking(false); }
  }
  function startAgain() {
    setFields(blank); setAdded(''); setError(''); setPreview(null);
  }
  if (added) return <div className="ssh-setup">
    <h3 role="status"><Check size={16} />{clusterLabel(added)} {ui("已加入主机列表")}</h3>
    <p>{ui("点主机卡片上的「连入主机」即可登录。密码或动态验证码按终端提示输入。")}</p>
    <div className="ssh-actions"><button className="button primary" onClick={() => { showHost(added); startAgain(); }}>{ui("查看主机卡片")}</button>
      <button className="button secondary" onClick={startAgain}>{ui("再配置一台")}</button></div>
  </div>;
  return <section className="ssh-setup" aria-labelledby={heading}>
    <h3 id={heading}>{preview ? (existing ? ui("已有同名配置") : ui("保存 SSH 配置")) : ui("填写超算登录信息")}</h3>
    {!preview ? <form onSubmit={prepare}>
      <p>{ui("准备好超算中心发给你的登录节点地址和用户名，再给这台机器起一个方便记的别名。")}</p>
      <fieldset disabled={working} className="ssh-fields">
        <label>{ui("主机别名")}<input required autoCapitalize="none" spellCheck={false} placeholder={ui("例如 lab-hpc")} value={fields.alias} onChange={e => change('alias', e.target.value)} /></label>
        <label>{ui("登录节点地址")}<input required autoCapitalize="none" spellCheck={false} placeholder={ui("例如 login.example.edu")} value={fields.hostname} onChange={e => change('hostname', e.target.value)} /></label>
        <label>{ui("超算用户名")}<input required autoCapitalize="none" spellCheck={false} placeholder={ui("例如 abc123")} value={fields.user} onChange={e => change('user', e.target.value)} /></label>
      </fieldset>
      <details><summary>{ui("端口和密钥路径（可选）")}</summary>
        <p>{ui("只有超算中心指定了端口或你已有专用密钥时才需要填写。")}</p>
        <fieldset disabled={working} className="ssh-fields">
          <label>{ui("SSH 端口")}<input inputMode="numeric" placeholder={ui("通常为 22")} value={fields.port} onChange={e => change('port', e.target.value)} /></label>
          <label>{ui("本机密钥文件路径")}<input spellCheck={false} placeholder={ui("例如 ~/.ssh/id_ed25519")} value={fields.identityFile} onChange={e => change('identityFile', e.target.value)} /></label>
        </fieldset>
      </details>
      {error && <p className="notice amber" role="alert">{error}</p>}
      <button type="submit" disabled={working} className="button primary">{working ? ui("正在检查别名…") : ui("下一步")}</button>
    </form> : <>
      {existing ? <p>{ui("本机已有别名")} <strong>{existing}</strong>{ui("。可以直接导入这条已有配置。要配置另一台机器，请返回修改别名。")}</p> :
        <ol className="ssh-instructions">
          <li><strong>{ui("在 Mac 终端打开配置文件")}</strong><p>{ui("复制下方命令，在「终端」中粘贴并按回车。「文本编辑」会打开配置文件，首次使用时会创建它。")}</p>
            <CopyText text={openConfig} label={ui("复制打开命令")} /></li>
          <li><strong>{ui("粘贴主机配置，按 ⌘S 保存")}</strong><p>{ui("空文件可以直接粘贴。如果已有配置，请保留开头的全局设置，在第一个 Host 或 Match 行前粘贴。如果只有全局设置，就粘贴到文件末尾的新行。")}</p>
            {includes && <p>{ui("你的配置引用了其他文件，请先确认这些文件里也没有同名别名。")}</p>}
            <CopyText text={preview.text} label={ui("复制主机配置")} /></li>
        </ol>}
      {error && <p className="notice amber" role="alert">{error}</p>}
      <div className="ssh-actions"><button className="button secondary" disabled={working} onClick={() => { setPreview(null); setError(''); }}>{ui("返回修改")}</button>
        <button className="button primary" disabled={working} onClick={() => void importHost()}>{working ? ui("正在读取…") : existing ? ui("导入已有配置") : ui("已保存，读取并加入列表")}</button></div>
    </>}
  </section>;
}
