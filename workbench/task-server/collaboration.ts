import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import { localToolIdSchema, localToolSchema, type LocalTool, type LocalToolsState } from '../src/tasks/local-tools.js';
import type { PlanItem, TaskRun } from '../src/tasks/types.js';

const id = z.string().min(1).max(160);
export const planInput = z.object({
  tasks: z.array(z.object({
    id: z.string().regex(/^[\w-]{1,100}$/), title: z.string().trim().min(1).max(200),
    description: z.string().max(10000), dependsOn: z.array(z.string().max(100)).max(20),
  }).strict()).min(1).max(20),
}).strict();
export const draftInput = z.object({ text: z.string().trim().min(1).max(80000) }).strict();
export type Contribution = { mode: 'plan'; plan: PlanItem[] } | { mode: 'draft'; output: string };
export interface TaskCollaboration {
  list(): unknown;
  get(taskId: string): unknown;
  submit(taskId: string, contribution: Contribution, source: NonNullable<TaskRun['source']>, model?: string): Promise<unknown>;
  localTools?: {
    agentView(): Promise<LocalToolsState>;
    upsert(tool: LocalTool): Promise<LocalToolsState>;
    remove(id: string): Promise<LocalToolsState>;
  };
}

export async function serveTaskMcp(req: IncomingMessage, res: ServerResponse, payload: unknown, tasks: TaskCollaboration) {
  const server = new McpServer({ name: 'chasey-tasks', version: '1.0.0' });
  const result = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data) }] });
  const read = { readOnlyHint: true, openWorldHint: false };
  const write = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  server.registerTool('list_tasks', { description: '列出当前追追项目的任务、编号、层级与状态。', inputSchema: {}, annotations: read }, () => result(tasks.list()));
  server.registerTool('get_task', { description: '读取指定任务、前置条件、最近的写作草稿和拆解建议。', inputSchema: { taskId: id }, annotations: read }, ({ taskId }) => result(tasks.get(taskId)));
  server.registerTool('propose_subtasks', { description: '为一个未拆解的任务提交建议，等待用户在画布中采纳。', inputSchema: { taskId: id, ...planInput.shape }, annotations: write },
    async ({ taskId, tasks: plan }) => result(await tasks.submit(taskId, { mode: 'plan', plan }, 'MCP')));
  server.registerTool('save_draft', { description: '将 Markdown 草稿作为新记录保存到任务，保留已有版本。', inputSchema: { taskId: id, ...draftInput.shape }, annotations: write },
    async ({ taskId, text }) => result(await tasks.submit(taskId, { mode: 'draft', output: text }, 'MCP')));
  const registry = tasks.localTools;
  if (registry) {
    server.registerTool('list_local_tools', {
      description: '读取使用者在「本机连接」中共享的工具路径和 Python 模块。关闭共享时清单为空。',
      inputSchema: {}, annotations: read,
    }, async () => result(await registry.agentView()));
    server.registerTool('register_local_tool', {
      description: '共享开启后登记本机工具配置。相同 id 会更新已有条目。app 的 path 指向应用，python 的 path 指向解释器、module 指明顶层模块名。此操作只保存配置。',
      inputSchema: { tool: localToolSchema }, annotations: { ...write, destructiveHint: true },
    }, async ({ tool }) => result(await registry.upsert(tool)));
    server.registerTool('remove_local_tool', {
      description: '共享开启后，按 id 从本机工具配置清单移除条目。',
      inputSchema: { id: localToolIdSchema }, annotations: { ...write, destructiveHint: true },
    }, async ({ id }) => result(await registry.remove(id)));
  }
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.once('close', () => { void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, payload);
}
