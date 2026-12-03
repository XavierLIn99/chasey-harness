export interface SshSetupFields {
  alias: string;
  hostname: string;
  user: string;
  port: string;
  identityFile: string;
}

function validHostname(hostname: string) {
  if (hostname.includes(':')) {
    if (!/^[a-f\d:.]+$/i.test(hostname)) return false;
    try { new URL('http://[' + hostname + ']/'); return true; } catch { return false; }
  }
  const labels = hostname.replace(/\.$/, '').split('.');
  if (labels.length === 4 && labels.every(part => /^\d+$/.test(part))) {
    return labels.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) <= 255);
  }
  return hostname.length <= 253 && labels.every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part));
}

export function buildSshSetup(fields: SshSetupFields) {
  const alias = fields.alias.trim();
  const hostname = fields.hostname.trim();
  const user = fields.user.trim();
  const port = fields.port.trim();
  const key = fields.identityFile.trim();
  if (!/^[a-z0-9][a-z0-9._-]{0,252}$/i.test(alias)) throw new Error('请用字母或数字开头的主机别名，可包含点、短横线和下划线。');
  if (!validHostname(hostname)) throw new Error('请填写超算的登录节点域名或 IP 地址，例如 login.example.edu。');
  if (!/^[a-z0-9_][a-z0-9_.@-]*$/i.test(user)) throw new Error('请填写超算中心分配的用户名，例如 abc123。');
  if (port && (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)) throw new Error('端口应为 1 到 65535 之间的整数。');
  if (key && (!/^(?:~\/|\/).+/.test(key) || /[\x00-\x1f\x7f"%`$\\]/.test(key))) throw new Error('请填写本机密钥的文件路径，例如 ~/.ssh/id_ed25519。');
  const lines = ['Host ' + alias, '    HostName ' + hostname, '    User ' + user];
  if (port) lines.push('    Port ' + Number(port));
  if (key) lines.push('    IdentityFile "' + key + '"');
  return { alias, text: lines.join('\n') + '\n\n' };
}
