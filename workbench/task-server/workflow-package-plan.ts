import { posix } from 'node:path';
import { parseDocument } from 'yaml';
import { z } from 'zod';

const text = z.string().trim().min(1).max(4000);
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/);
const lines = z.array(text).max(50).optional();
const fields = z.record(z.string().min(1).max(100), text).optional();
const taskFile = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*\.task\.yaml$/);
const workflow = z.object({
  schema_version: z.literal('1.0'), entry_task: taskFile, applicable_if: lines, not_applicable_if: lines,
  prerequisites: fields, global_conventions: fields, non_goals: lines, success_criteria: lines, human_gates: lines,
});
const task = z.object({
  schema_version: z.literal('1.0'), task_id: id, purpose: text, prerequisites: fields, inputs: fields, outputs: fields,
  steps: z.array(z.object({
    id, action: text, subtask: taskFile.optional(), produces: fields, checks: fields,
    routes: z.array(z.object({ condition: text, evidence: text, response: text, max_attempts: z.number().int().positive().optional(), message: text.optional() })).max(20).optional(),
  })).min(1).max(50),
});
const pipeline = z.object({
  schema_version: z.literal('1.0'), description: text, default_policy: text.optional(), human_gates: lines,
  steps: z.array(z.object({
    id, description: text, workflow: id, optional: z.boolean().optional(), input_root: text.optional(),
    policy: text.optional(), human_gate_after: z.boolean().optional(),
  })).min(1).max(50),
});

function readYaml<T>(source: string, schema: z.ZodType<T>): T {
  const doc = parseDocument(source, { schema: 'core', strict: true, prettyErrors: false });
  if (doc.errors.length || doc.warnings.length) throw Error('原包的 YAML 格式无法读取。');
  const value = schema.safeParse(doc.toJS({ maxAliasCount: 0 }));
  if (!value.success) throw Error('原包的流程或步骤定义无效。');
  return value.data;
}

// These are display names only. The package controls which steps exist, their contents, and their order.
const stepNames: Record<string, string> = {
  map: '确定片段与原子映射', place: '放置吸附物', generate: '生成输入文件', monitor: '检查计算状态',
  wrapup: '整理计算结果', discover: '查找计算目录', validate: '校验输入与输出', persist: '保存核查记录',
  select: '选择模式来源', align: '对齐端点', interpolate: '生成路径图像',
  validate_layout: '校验算例目录', prepare_go: '校验结构优化输入', audit_frequency: '核查振动频率',
  audit_endpoints: '核查端点频率', review_barriers: '复查能垒相关算例',
};
function stepTitle(key: string, action: string) {
  return Object.hasOwn(stepNames, key) ? stepNames[key] : action.slice(0, 240);
}
function section(label: string, value?: string[] | Record<string, string>) {
  const items = Array.isArray(value) ? value : Object.entries(value ?? {}).map(([k, v]) => k + ' — ' + v);
  return items.length ? label + '\n' + items.join('\n') : '';
}
function paragraphs(...items: (string | undefined)[]) {
  return items.filter(Boolean).join('\n\n');
}
const sourceLine = (path: string) => '来源　DFT Workbench 1.0.0 · ' + path;
function outcome(response: string) {
  const names: Record<string, string> = { HUMAN_GATE: '人工确认', SUCCESS: '通过', FAIL: '失败', RETRY: '重试' };
  return Object.hasOwn(names, response) ? names[response] : response;
}

interface Step { id: string; title: string; description: string; optional?: boolean }
export async function packagePlan(selected: { name: string; path: string }, read: (path: string) => Promise<string>) {
  const { path, name: title } = selected;
  const source = await read(path);
  let description: string;
  const steps: Step[] = [];
  if (path.startsWith('pipelines/')) {
    const plan = readYaml(source, pipeline);
    description = paragraphs(plan.description, plan.default_policy && '默认策略　' + plan.default_policy,
      section('人工确认', plan.human_gates), sourceLine(path));
    for (const step of plan.steps) {
      steps.push({ id: step.id, title: stepTitle(step.id, step.description), optional: step.optional ?? false,
        description: paragraphs(step.description, '引用流程　' + step.workflow, step.input_root && '输入位置　' + step.input_root,
          step.policy && '指定策略　' + step.policy, step.human_gate_after ? '本步骤完成后需要人工确认。' : '', sourceLine(path) + '#' + step.id) });
    }
  } else {
    const plan = readYaml(source, workflow);
    const folder = posix.dirname(path);
    description = paragraphs(section('适用条件', plan.applicable_if), section('不适用条件', plan.not_applicable_if),
      section('前置条件', plan.prerequisites), section('原包约定', plan.global_conventions), section('范围限制', plan.non_goals),
      section('验收要求', plan.success_criteria), section('人工确认', plan.human_gates), sourceLine(path));
    let loaded = 0;
    async function expand(filename: string, parents: string[], prefix: string) {
      if (parents.includes(filename) || parents.length >= 8 || ++loaded > 50) throw Error('原包的子任务引用存在循环或层级过深。');
      const file = posix.join(folder, filename);
      const definition = readYaml(await read(file), task);
      const context = paragraphs(definition.purpose, section('前置条件', definition.prerequisites),
        section('输入', definition.inputs), section('任务产物', definition.outputs), sourceLine(file));
      if (!prefix) description = paragraphs(description, context);
      const begin = steps.length;
      for (const step of definition.steps) {
        const key = prefix ? prefix + '/' + step.id : step.id;
        if (key.length > 160) throw Error('原包的步骤标识过长。');
        const routes = step.routes?.map(route => [outcome(route.response), route.condition, route.evidence, route.message,
          route.max_attempts && '最多重试 ' + route.max_attempts + ' 次'].filter(Boolean).join(' · '));
        const requirements = paragraphs(section('产物', step.produces), section('核查项', step.checks),
          section('按条件处理', routes), sourceLine(file) + '#' + step.id);
        if (step.subtask) {
          await expand(step.subtask, [...parents, filename], key);
          const last = steps[steps.length - 1];
          last.description = paragraphs(last.description, '上级步骤　' + step.action, requirements);
        } else {
          steps.push({ id: key, title: stepTitle(step.id, step.action), description: paragraphs(step.action, requirements) });
          if (steps.length > 50) throw Error('展开后的任务超过画布单次可接收的 50 个步骤。');
        }
      }
      if (prefix) steps[begin].description = paragraphs(steps[begin].description, context);
    }
    await expand(plan.entry_task, [], '');
  }
  if (new Set(steps.map(step => step.id)).size !== steps.length) throw Error('原包的步骤标识重复。');
  if (description.length > 30000 || steps.some(s => s.description.length > 30000)) throw Error('原包的步骤说明超过画布允许的长度。');
  return { title, description, steps };
}
