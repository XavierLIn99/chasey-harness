// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolInstallReport } from '../src/tasks/tool-install';
import { codexText } from '../task-server/codex-text';
import { getToolInstallAdvice } from '../task-server/tool-install-advice';

vi.mock('../task-server/codex-text', () => ({ codexText: vi.fn() }));
const signal = new AbortController().signal;
const report: ToolInstallReport = {
  id: 'private-record', name: 'private-label', tool: 'vesta', platform: 'darwin', arch: 'arm64',
  checkedAt: new Date().toISOString(), installed: { status: 'found', version: '3.5.9', path: '/Users/private-name/VESTA.app', message: 'private-diagnostic' },
  release: { version: '4.0.0', source: '官方网站', page: 'https://example.test',
    artifact: { fileName: 'private-file.zip', label: '原始文件', url: 'https://example.test/private-link' } },
  comparison: '可更新',
};
const good = JSON.stringify({ explanation: '本机的 VESTA 比官方版本早。', action: 'download' });
afterEach(() => vi.clearAllMocks());

describe('local tool install advice', () => {
  it('uses Codex text mode with stripped public facts and renders only an available recommendation', async () => {
    vi.mocked(codexText).mockResolvedValue(good);
    const advice = await getToolInstallAdvice('codex', report, '/codex', signal);
    expect(advice.mode).toBe('generated');
    expect(advice.text).toContain('点安装助手中的下载按钮');
    const prompt = vi.mocked(codexText).mock.calls[0][1];
    expect(prompt).toContain('3.5.9'); expect(prompt).toContain('4.0.0'); expect(prompt).toContain('arm64');
    expect(prompt).not.toMatch(/private-|example\.test|\/Users/);
  });

  it('hands a redacted prompt to the selected custom, Harness or desktop-only Claude client without calling another provider', async () => {
    for (const cli of ['harness', 'claude', 'custom'] as const) {
      const advice = await getToolInstallAdvice(cli, { ...report, tool: 'conda' }, undefined, signal, { findClaude: async () => undefined });
      expect(advice.mode).toBe('handoff'); expect(advice.text).toContain('Miniforge');
      expect(advice.text).not.toContain('private-');
    }
    expect(codexText).not.toHaveBeenCalled();
  });

  it('discards invented links, unavailable actions and malformed answers', async () => {
    for (const answer of [JSON.stringify({ explanation: '请看 https://bad.example', action: 'official' }), good, 'bad data']) {
      vi.mocked(codexText).mockResolvedValueOnce(answer);
      await expect(getToolInstallAdvice('codex', { ...report, release: { source: '官网', page: report.release.page } }, '/codex', signal)).rejects.toThrow('核实');
    }
  });

  it('preserves actionable account errors without echoing CLI output', async () => {
    vi.mocked(codexText).mockRejectedValueOnce({ stderr: 'quota request failed with secret-value' });
    await expect(getToolInstallAdvice('codex', report, '/codex', signal)).rejects.toThrow('额度或请求频率');
    await expect(getToolInstallAdvice('codex', report, undefined, signal)).rejects.toThrow('登录');
  });

  it('explains only the selected VESTA channel and suppresses unverified direct download instructions', async () => {
    const noFile: ToolInstallReport = { ...report, channel:'development', release: { source:'官网', page:report.release.page, note:'private-note' } };
    vi.mocked(codexText).mockResolvedValueOnce(JSON.stringify({ explanation:'请点击下载按钮。', action:'official' }));
    await expect(getToolInstallAdvice('codex', noFile, '/codex', signal)).rejects.toThrow('核实');
    const prompt = vi.mocked(codexText).mock.calls[0][1];
    expect(prompt).toContain('"发布渠道":"开发版"');
    expect(prompt).toContain('没有已核实的本机安装包');
    expect(prompt).not.toContain('private-note');
    const action = '核对个人检查项中选择的工具或环境，再运行版本检查。';
    vi.mocked(codexText).mockResolvedValueOnce(JSON.stringify({ explanation:'未确认本机版本。建议先' + action, action:'recheck' }));
    const result = await getToolInstallAdvice('codex', report, '/codex', signal);
    expect(result.text.split(action)).toHaveLength(2);
  });

  it.skipIf(process.platform === 'win32')('passes Claude only facts on stdin and disables tools, hooks, MCP, and session persistence', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chasey-advice-test-'));
    try {
      const cli = join(dir, 'claude'), capture = join(dir, 'call.json');
      await writeFile(cli, '#!/usr/bin/env node\n' +
        'const fs=require("node:fs"); let p=""; process.stdin.on("data",c=>p+=c).on("end",()=>{' +
        'fs.writeFileSync(' + JSON.stringify(capture) + ',JSON.stringify({args:process.argv.slice(2),prompt:p,cwd:process.cwd()}));' +
        'process.stdout.write(' + JSON.stringify(good) + ');});', { mode: 0o700 });
      expect((await getToolInstallAdvice('claude', report, undefined, signal, { findClaude: async () => cli })).mode).toBe('generated');
      const { args, prompt, cwd } = JSON.parse(await readFile(capture, 'utf8'));
      expect(args[args.indexOf('--tools') + 1]).toBe('');
      expect(args).toEqual(expect.arrayContaining(['--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands', '{"disableAllHooks":true}']));
      expect(args).not.toContain(prompt); expect(prompt).toContain('VESTA');
      expect(prompt).not.toContain('/Users/private-name');
      await expect(readFile(join(cwd, 'response'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(dir, { force: true, recursive: true }); }
  });
});
