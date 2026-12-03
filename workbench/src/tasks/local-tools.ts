import { z } from 'zod';

export const localToolIdSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/, '标识须以小写字母开头，可包含小写字母、数字、短横线或下划线，最多 64 个字符。');
export const localToolPathSchema = z.string().trim().min(1).max(4096)
  .refine(path => !/[\u0000-\u001f\u007f]/.test(path) && /^(?:\/|[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/.test(path), '请填写完整的本机路径。');

export const localToolSchema = z.object({
  id: localToolIdSchema,
  name: z.string().trim().min(1, '请填写工具名称。').max(120).regex(/^[^\u0000-\u001f\u007f]+$/),
  kind: z.enum(['app', 'python']),
  path: localToolPathSchema,
  module: z.string().trim().max(128).regex(/^[A-Za-z_][A-Za-z0-9_]*$/, '请填写一个 Python 顶层模块名，例如 ase。').optional(),
}).strict().superRefine((tool, context) => {
  if (tool.kind === 'python' && !tool.module) {
    context.addIssue({ code: 'custom', path: ['module'], message: 'Python 库需要填写模块名。' });
  }
  if (tool.kind === 'app' && tool.module !== undefined) {
    context.addIssue({ code: 'custom', path: ['module'], message: '可视化软件只需填写应用路径。' });
  }
});

export const localToolsStateSchema = z.object({
  enabled: z.boolean(),
  tools: z.array(localToolSchema).refine(tools => new Set(tools.map(tool => tool.id)).size === tools.length),
}).strict();

export type LocalTool = z.infer<typeof localToolSchema>;
export type LocalToolsState = z.infer<typeof localToolsStateSchema>;
export type LocalToolCheck = { ok: boolean; message: string };
