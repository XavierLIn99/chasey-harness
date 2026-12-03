import { ui } from './interface-language';
import { useEffect, useState } from 'react';
import { ChevronRight, Copy } from 'lucide-react';
import type { LocalAssistantId } from './LocalAssistant';

const endpoint = 'http://127.0.0.1:4320/mcp';
const setupText: Record<LocalAssistantId, string> = {
  codex: 'codex mcp add chasey-tasks --url ' + endpoint,
  claude: 'claude mcp add --scope user --transport http chasey-tasks ' + endpoint,
  harness: "- id: mcp-chasey-tasks\n  name: '@deepseek-ai/dsh-mcp-client'\n  config:\n    serverName: chasey-tasks\n    transport: streamable-http\n    url: " + endpoint,
};

function ClientInstructions({ id, name }: { id: LocalAssistantId; name: string }) {
  const [feedback, setFeedback] = useState('');
  const harness = id === 'harness';

  async function copy() {
    try {
      await navigator.clipboard.writeText(setupText[id]);
      setFeedback(harness ? ui("已复制配置。") : ui("已复制命令。"));
    } catch {
      setFeedback(ui("请选中上方内容，按 ⌘C 复制。"));
    }
  }

  return <ol className="chat-setup-steps">
    <li><strong>{ui("在")} {name} {ui("里登记追追的地址")}</strong>
      <p>{harness
        ? ui("把下面这段内容加入本机 Harness 的 MCP 客户端配置，保存后重新打开会话。每台电脑通常只需配置一次。")
        : ui("打开这台 Mac 的「终端」，粘贴下面的命令，按回车。它只会在助手的设置里登记追追的地址，每台电脑通常只需运行一次。")}</p>
      <pre tabIndex={0}>{setupText[id]}</pre>
      <button type="button" className="button secondary small-button" onClick={() => void copy()}><Copy size={13}/>{harness ? ui("复制配置") : ui("复制命令")}</button>
      <span className="copy-feedback" role="status">{feedback}</span>
      {id === 'codex' && <details className="command-help"><summary>{ui("终端提示 command not found 怎么办？")}</summary>
        <p>{ui("这表示终端找不到 Codex 的命令入口。如果使用这台 Mac 上 ChatGPT 应用内置的 Codex，可以复制下面的完整路径命令运行。")}</p>
        <pre tabIndex={0}>"/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex" mcp add chasey-tasks --url {endpoint}</pre>
        <p>{ui("若提示路径不存在，请确认 Codex 命令行工具已安装。登记成功后，继续检查上方聊天接口的状态。")}</p>
      </details>}
    </li>
    <li><strong>{ui("打开一个新的")} {name} {ui("聊天，试着问")}</strong>
      <blockquote>{ui("列出我在追追里的任务。")}</blockquote>
      <p>{ui("看到画布里的任务名称，就说明接通了。之后可以请助手把草稿存回指定任务，或提交子任务建议供你采纳。")}</p>
    </li>
  </ol>;
}

// This checks the local service only. A chat must still register it in its own client.
function ChatServiceCheck() {
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'checking' | 'ready' | 'unavailable'>('checking');
  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 5000);
    let active = true;
    async function check() {
      try {
        const response = await fetch('/mcp', {
          method: 'POST', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
            protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'chasey-settings', version: '1' },
          } }),
        });
        const reply = response.ok ? await response.json() : null;
        if (active) setStatus(reply?.result?.serverInfo?.name === 'chasey-tasks' ? 'ready' : 'unavailable');
      } catch {
        if (active) setStatus('unavailable');
      } finally { window.clearTimeout(timeout); }
    }
    void check();
    return () => { active = false; window.clearTimeout(timeout); controller.abort(); };
  }, [attempt]);
  return <div className="chat-service-check">
    <span role="status">{status === 'checking' ? ui("正在检查追追的聊天接口…") : status === 'ready'
      ? ui("追追的聊天接口已就绪。首次使用时，请按下方步骤连接助手。")
      : ui("暂未连到追追的聊天接口。可先查看配置，启用新版后台后再检查。")}</span>
    <button type="button" className="text-button" disabled={status === 'checking'} onClick={() => { setStatus('checking'); setAttempt(a => a + 1); }}>{ui("重新检查接口")}</button>
  </div>;
}

export function ChatTaskAccess({ id, name }: { id: LocalAssistantId; name: string }) {
  const [open, setOpen] = useState(false);
  return <details className="chat-task-access" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><ChevronRight aria-hidden="true" size={17}/><span>{ui("从")} {name} {ui("聊天访问追追")}</span><small>{ui("可选")}</small></summary>
    {open && <div className="chat-setup-content">
      <p>{ui("MCP 是助手读写追追任务的接口。想直接在聊天里查任务、存草稿时，再做这项设置。")}</p>
      <ChatServiceCheck/>
      <ClientInstructions key={id} id={id} name={name}/>
    </div>}
  </details>;
}
