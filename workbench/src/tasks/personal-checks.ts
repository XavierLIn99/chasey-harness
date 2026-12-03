import { z } from 'zod';
import { localToolIdSchema, localToolPathSchema, localToolSchema } from './local-tools.js';

export const personalCheckIdSchema = localToolIdSchema;
export const personalCheckSchema = z.object({
  id: personalCheckIdSchema,
  name: localToolSchema.shape.name,
  kind: z.enum(['app', 'python', 'conda', 'interpreter']),
  path: localToolPathSchema.optional(),
  module: localToolSchema.shape.module,
}).strict().superRefine((check, context) => {
  if (check.kind === 'python' && !check.module) {
    context.addIssue({code:'custom', path:['module'], message:'请填写 Python 顶层模块名。'});
  }
  if (check.kind !== 'python' && check.module !== undefined) {
    context.addIssue({code:'custom', path:['module'], message:'仅 Python 库需要模块名。'});
  }
  if (check.kind === 'app' && !check.path && !presetViewer(check)) {
    context.addIssue({code:'custom', path:['path'], message:'请为自定义应用选择本机路径。'});
  }
});

export type PersonalCheck = z.infer<typeof personalCheckSchema>;
export type PersonalCheckResult = Pick<PersonalCheck, 'id'|'name'|'kind'|'module'|'path'> & {
  status: 'found'|'missing'|'unchecked';
  message: string;
  version?: string;
};
export type PersonalCheckReport = {
  checkedAt: string;
  items: PersonalCheckResult[];
  pythonOptions?: { label:string; path:string }[];
};

export function presetViewer(check: {name:string;id:string}): 'ovito'|'vesta'|undefined {
  const name = check.name.toLowerCase().replace(/[ _-]+/g, '');
  if (['ovito','ovitobasic','ovitopro'].includes(name) || /^ovito(?:$|-)/.test(check.id)) return 'ovito';
  if (name === 'vesta' || /^vesta(?:$|-)/.test(check.id)) return 'vesta';
}
