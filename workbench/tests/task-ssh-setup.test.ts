// @vitest-environment node
import { expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSshSetup } from '../src/tasks/sshSetup';
import { parseSshConfig } from '../task-server/ssh-config';

const fields = { alias: 'lab', hostname: 'login.example.edu', user: 'abc123', port: '', identityFile: '' };

test('the generated block can be discovered and interpreted by OpenSSH without a connection', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chasey-ssh-guide-'));
  try {
    const config = join(dir, 'config');
    const draft = buildSshSetup({ ...fields, hostname: '2001:db8::1', identityFile: '/keys/lab key', port: '2222' });
    const contents = draft.text + 'Host old\n    HostName old.example.edu\nHost *\n    User fallback\n';
    await writeFile(config, contents, { mode: 0o600 });
    expect(parseSshConfig(contents).aliases).toEqual(['lab', 'old']);
    const inspect = (alias: string) => execFileSync('ssh', ['-G', '-F', config, alias], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const result = inspect('lab');
    for (const setting of ['hostname 2001:db8::1', 'user abc123', 'port 2222', 'identityfile /keys/lab key']) {
      expect(result.split('\n')).toContain(setting);
    }
    expect(inspect('old').split('\n')).toContain('user fallback');
    expect(buildSshSetup(fields).text).toBe('Host lab\n    HostName login.example.edu\n    User abc123\n\n');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test.each([
  { alias: 'lab*' }, { hostname: 'ssh://login.example.edu' }, { hostname: '256.0.0.1' },
  { hostname: 'localhost\nHost next' }, { user: 'abc 123' }, { port: '0' }, { port: '65536' },
  { identityFile: 'private key contents' }, { identityFile: '~/.ssh/file\nAnotherDirective yes' },
])('invalid inputs do not generate a configuration (%o)', patch => {
  expect(() => buildSshSetup({ ...fields, ...patch })).toThrow();
});
