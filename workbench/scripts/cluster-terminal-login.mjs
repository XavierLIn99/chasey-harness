// Runs in the user's Terminal, with OpenSSH attached directly to its TTY.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { realpath, rename, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

const [id, dir, mode] = process.argv.slice(2);
if (!/^[a-z0-9][a-z0-9._-]{0,252}$/i.test(id ?? '') || !dir || !/^chasey-login-[a-zA-Z0-9]+$/.test(basename(dir))
  || await realpath(dirname(dir)) !== await realpath('/tmp') || !existsSync(dir)) process.exit(1);

console.log('正在连接 ' + id + '。如提示 Verification code 或 OTP，请输入现有验证器中的当前动态码。');
// In shared mode use exactly the same configured control path as plain 'ssh <alias>'.
const transport = mode === 'shared' ? [] : ['-M', '-S', join(dir, 'cm-%C'), '-o', 'ControlPersist=20m'];
const child = spawn('/usr/bin/ssh', ['-T', ...transport, '-o', 'BatchMode=no',
  '-o', 'KbdInteractiveAuthentication=yes', '-o', 'PreferredAuthentications=gssapi-with-mic,hostbased,publickey,keyboard-interactive,password',
  '-o', 'ServerAliveInterval=60', '-o', 'ServerAliveCountMax=3', '-o', 'ConnectTimeout=20', '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no', '-x', id, 'true'], {stdio:'inherit', env:{...process.env, SSH_ASKPASS_REQUIRE:'never'}});
const cancel = () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); };
process.once('SIGINT', cancel);
process.once('SIGHUP', cancel);
process.once('SIGTERM', cancel);
const deadline = Date.now() + 180000;
const timer = setInterval(() => { if (Date.now() >= deadline || !existsSync(dir)) cancel(); }, 500);
const code = await new Promise(resolve => {
  child.once('error', () => resolve(1));
  child.once('exit', status => resolve(status ?? 1));
});
clearInterval(timer);
if (existsSync(dir)) {
  try {
    await writeFile(join(dir, 'result.tmp'), String(code), {mode:0o600});
    await rename(join(dir, 'result.tmp'), join(dir, 'result'));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  console.log(code === 0 ? '认证完成，请回到追追查看资源。' : '登录未完成，请查看上方 SSH 提示。');
} else console.log('追追已结束本次登录。');
process.exitCode = code;
