import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { WorkflowPackage } from '../src/tasks/WorkflowPackage';
import { createInitialWorkspace } from '../src/tasks/model';
import type { WorkflowRequest } from '../src/tasks/WorkflowSources';

test('preview writes only after confirmation and retries the edited, filtered plan with the same root ID', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const file = { name: '测试方案', path: 'pipelines/example.yaml' };
  const skill = { name: '技能说明', path: 'skills/example/SKILL.md' };
  const steps = [
    { id: 'a', title: '第一步', description: '准备' }, { id: 'b', title: '第二步', description: '额外检查', optional: true },
    { id: 'c', title: '第三步', description: '核对' },
  ];
  const get: WorkflowRequest = async <T>(path: string, body?: unknown) => {
    expect(body).toBeUndefined();
    if (path.includes('/plan?')) return { title: file.name, description: '目标', steps } as T;
    if (path.includes('/file?')) return { text: '原文件' } as T;
    return { name: '测试包', version: '1.0.0', source: '本机测试', workflows: [], pipelines: [file], skills: [skill], documents: [] } as T;
  };
  const create = vi.fn().mockRejectedValueOnce(new Error('保存失败')).mockResolvedValue(undefined);
  const tasks = createInitialWorkspace().tasks;
  function button(label: string) {
    const matched = [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label);
    expect(matched, label).toBeDefined();
    return matched!;
  }
  const click = (label: string) => act(async () => { button(label).click(); });
  try {
    await act(async () => root.render(createElement(WorkflowPackage, { tasks, onCreatePlan: create, close: () => {}, request: get })));
    await click('技能 · 1');
    expect(host.textContent).not.toContain('用这套流程创建任务');
    await click('组合方案 · 1');
    await click('用这套流程创建任务');
    await click('取消');
    expect(create).not.toHaveBeenCalled();
    await click('用这套流程创建任务');
    const checkboxes = host.querySelectorAll<HTMLInputElement>('[type="checkbox"]');
    expect([...checkboxes].map(b => b.checked)).toEqual([true, false, true]);
    const nameField = host.querySelector<HTMLInputElement>('[aria-label="步骤 3 名称"]')!;
    const target = host.querySelector('select')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(nameField, '核对实际结果');
      nameField.dispatchEvent(new Event('input', { bubbles: true }));
      target.value = tasks[0].id;
      target.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await click('确认创建任务（2 个步骤）');
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('保存失败');
    expect(host.querySelector<HTMLInputElement>('[aria-label="步骤 3 名称"]')?.value).toBe('核对实际结果');
    await click('确认创建任务（2 个步骤）');
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0]).toEqual(create.mock.calls[0][0]);
    expect(create.mock.calls[0][0]).toMatchObject({
      type: 'addWorkflowPlan', rootId: expect.any(String), parentId: tasks[0].id, sourcePath: file.path,
      steps: [
        { id: 'a', dependsOn: [] }, { id: 'c', title: '核对实际结果', dependsOn: ['a'] },
      ],
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
