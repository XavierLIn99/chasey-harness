// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { test, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTaskServer } from '../task-server/server';

test('an MCP assistant can manage shared tool registrations only while the user enables them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chasey-local-tools-mcp-'));
  const app = await createTaskServer({ root });
  const client = new Client({ name: 'tool-registry-check', version: '1' });
  const tool = { id: 'ase', name: 'ASE', kind: 'python', path: '/example/env/bin/python', module: 'ase' };
  try {
    await new Promise<void>((resolve, reject) => {
      app.server.once('error', reject);
      app.server.listen(0, '127.0.0.1', resolve);
    });
    const base = 'http://127.0.0.1:' + (app.server.address() as AddressInfo).port;
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base)));
    const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
    const list = async () => {
      const result = await call('list_local_tools');
      expect(result.isError).toBeFalsy();
      return JSON.parse((result.content as { text: string }[])[0].text);
    };
    const setEnabled = async (enabled: boolean) => {
      const res = await fetch(base + '/api/v1/local-tools', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Chasey-Client': 'task-canvas' },
        body: JSON.stringify({ action: 'setEnabled', enabled }),
      });
      expect(res.ok).toBe(true);
    };
    const exposed = (await client.listTools()).tools.map(row => row.name).filter(name => name.includes('local_tool'));
    expect(exposed.sort()).toEqual(['list_local_tools', 'register_local_tool', 'remove_local_tool']);
    expect(await list()).toEqual({ enabled: false, tools: [] });
    expect((await call('register_local_tool', { tool })).isError).toBe(true);
    await setEnabled(true);
    expect((await call('register_local_tool', { tool })).isError).toBeFalsy();
    const updated = { ...tool, path: '/example/other/bin/python' };
    expect((await call('register_local_tool', { tool: updated })).isError).toBeFalsy();
    expect(await list()).toEqual({ enabled: true, tools: [updated] });
    expect((await call('register_local_tool', { tool: { ...tool, module: 'ase; invalid' } })).isError).toBe(true);
    await setEnabled(false);
    expect(await list()).toEqual({ enabled: false, tools: [] });
    expect((await call('register_local_tool', { tool })).isError).toBe(true);
    expect((await call('remove_local_tool', { id: tool.id })).isError).toBe(true);
    await setEnabled(true);
    expect(await list()).toEqual({ enabled: true, tools: [updated] });
    expect((await call('remove_local_tool', { id: tool.id })).isError).toBeFalsy();
    expect(await list()).toEqual({ enabled: true, tools: [] });
  } finally {
    await client.close();
    await app.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});
