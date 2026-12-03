import { expect, it } from 'vitest';
import { createInitialWorkspace, mutateWorkspace, validateWorkspace } from '../src/tasks/model';
import type { CatalogItem } from '../src/tasks/workflow-library';
import type { ProjectTaskType } from '../src/tasks/types';

const uuid = () => crypto.randomUUID();

it('creates named instances of the pinned workflow directly below the project, and keeps steps independent of the template and its type', () => {
  let w = createInitialWorkspace();
  const root = w.tasks[0];
  const draft: CatalogItem = {
    id:uuid(),version:1,title:'结构优化',purpose:'使结构弛豫',steps:['检查结构','读取受力'],
    checks:['最大受力收敛'],status:'draft',createdAt:root.createdAt,note:'',kind:'workflow',
    stepTools:[[{entryId:uuid(),version:2,title:'检查器'}],[]],
  };
  const definition: ProjectTaskType = {id:uuid(),projectId:root.id,name:'GO',workflow:{entryId:draft.id,version:1,title:draft.title}};
  expect(() => mutateWorkspace(w,{type:'saveProjectTaskType',definition},undefined,{...draft,kind:'tool'})).toThrow('工作流');
  w = mutateWorkspace(w,{type:'saveProjectTaskType',definition},undefined,draft);
  expect(() => mutateWorkspace(w,{type:'saveProjectTaskType',definition:{...definition,name:'改名'},expected:null},undefined,draft)).toThrow('已被修改');
  const op = {type:'createProjectTask' as const,id:uuid(),projectId:root.id,typeId:definition.id,title:'构型甲',description:'优化甲',expectedWorkflow:definition.workflow};
  const rev = w.revision;
  w = mutateWorkspace(w,op,undefined,draft);
  expect(w.revision).toBe(rev + 1);
  const rootOfA = w.tasks.find(t=>t.id===op.id)!;
  expect(rootOfA).toMatchObject({title:'构型甲',projectTypeId:definition.id,parentId:root.id,librarySource:definition.workflow});
  expect(rootOfA.description).toContain('优化甲');
  expect(rootOfA.description).toContain('最大受力收敛');
  const steps = w.tasks.filter(t=>t.parentId===op.id);
  expect(steps.map(t=>t.title)).toEqual(draft.steps);
  expect(steps[0].tools).toEqual(draft.stepTools![0]);
  expect(w.dependencies.some(dep => dep.source === steps[0].id && dep.target === steps[1].id)).toBe(true);
  w = mutateWorkspace(w,{type:'updateTask',id:op.id,patch:{title:'甲已改名'}});
  expect(mutateWorkspace(w,op)).toBe(w);
  expect(() => mutateWorkspace(w,{...op,title:'其他计算'})).toThrow('编号');

  const manual = {id:uuid(),projectId:root.id,name:'人工复核'};
  w = mutateWorkspace(w,{type:'saveProjectTaskType',definition:manual});
  const sameName = {...manual,id:uuid(),name:'go'};
  expect(() => mutateWorkspace(w,{type:'saveProjectTaskType',definition:sameName})).toThrow('名称');
  w = mutateWorkspace(w,{type:'classifyProjectTask',taskId:op.id,typeId:manual.id});
  expect(w.tasks.find(t=>t.id===op.id)?.librarySource).toEqual(definition.workflow);
  w = mutateWorkspace(w,{type:'saveProjectTaskType',definition:{...definition,workflow:undefined}});
  const second = {...op,id:uuid(),title:'构型乙',expectedWorkflow:null};
  expect(() => mutateWorkspace(w,{...second,expectedWorkflow:definition.workflow})).toThrow('版本已变更');
  w = mutateWorkspace(w,second);
  expect(w.tasks.some(t=>t.parentId===second.id)).toBe(false);
  expect(w.tasks.filter(t=>t.parentId===op.id)).toHaveLength(2);
  w = mutateWorkspace(w,{type:'deleteProjectTaskType',projectId:root.id,id:manual.id});
  expect(w.tasks.find(t=>t.id===op.id)?.projectTypeId).toBeUndefined();
  expect(w.tasks.find(t=>t.id===op.id)?.librarySource).toEqual(definition.workflow);
  expect(validateWorkspace(JSON.parse(JSON.stringify(w)))).toEqual(w);
});

it('requires direct project membership and drops obsolete classifications on move or delete, while preserving the old workspace format', () => {
  let w = createInitialWorkspace();
  const project = w.tasks[0], other=uuid();
  expect(w.projectTaskTypes).toBeUndefined();
  expect(validateWorkspace(w)).toEqual(w);
  w = mutateWorkspace(w,{type:'addTask',id:other,title:'其他课题'});
  const definition = {id:uuid(),projectId:project.id,name:'频率'};
  const direct = w.tasks.find(t=>t.parentId===project.id)!;
  const nested = w.tasks.find(t=>t.parentId===direct.id)!;
  w = mutateWorkspace(w,{type:'saveProjectTaskType',definition});
  w = mutateWorkspace(w,{type:'classifyProjectTask',taskId:direct.id,typeId:definition.id});
  expect(() => mutateWorkspace(w,{type:'classifyProjectTask',taskId:nested.id,typeId:definition.id})).toThrow('课题');
  expect(() => mutateWorkspace(w,{type:'createProjectTask',id:uuid(),projectId:other,typeId:definition.id,title:'跨课题'})).toThrow('当前课题');
  expect(() => mutateWorkspace(w,{type:'moveTask',id:project.id,parentId:other})).toThrow('配置任务类型');
  expect(() => validateWorkspace({...w,projectTaskTypes:[]})).toThrow('类型');
  expect(() => validateWorkspace({...w,projectTaskTypes:[{...definition,projectId:nested.id}]})).toThrow('所属课题');
  w = mutateWorkspace(w,{type:'moveTask',id:direct.id,parentId:other});
  expect(w.tasks.find(t=>t.id===direct.id)?.projectTypeId).toBeUndefined();
  expect(w.tasks.find(t=>t.id===nested.id)?.parentId).toBe(direct.id);
  w = mutateWorkspace(w,{type:'deleteTask',id:project.id});
  expect(w.projectTaskTypes).toEqual([]);
});

it('inserts a workflow instance at a named sibling without changing dependencies or duplicating a replayed request', () => {
  let w = createInitialWorkspace();
  const projectId=w.tasks[0].id;
  const peers=w.tasks.filter(t=>t.parentId===projectId);
  const template: CatalogItem = {
    id:uuid(),version:1,title:'GO',purpose:'',kind:'workflow',steps:['准备','检查'],checks:[],status:'draft',createdAt:w.updatedAt,note:'',
  };
  const definition={id:uuid(),projectId,name:'优化',workflow:{entryId:template.id,version:1,title:template.title}};
  w=mutateWorkspace(w,{type:'saveProjectTaskType',definition},undefined,template);
  const oldEdges=w.dependencies;
  const create={type:'createProjectTask' as const,id:uuid(),projectId,typeId:definition.id,title:'第二个构型',relativeTo:{siblingId:peers[1].id,side:'before' as const}};
  const wrongAnchor = w.tasks.find(t=>t.parentId===peers[0].id)!;
  const before = JSON.stringify(w);
  expect(() => mutateWorkspace(w,{...create,relativeTo:{siblingId:wrongAnchor.id,side:'after'}},undefined,template)).toThrow('同级');
  expect(JSON.stringify(w)).toBe(before);
  w=mutateWorkspace(w,create,undefined,template);
  expect(w.tasks.filter(t=>t.parentId===projectId).slice(0,3).map(t=>t.id)).toEqual([peers[0].id,create.id,peers[1].id]);
  const steps=w.tasks.filter(t=>t.parentId===create.id);
  expect(steps.map(s=>s.title)).toEqual(template.steps);
  expect(w.dependencies.slice(0,oldEdges.length)).toEqual(oldEdges);
  expect(w.dependencies.slice(oldEdges.length)).toEqual([{id:expect.any(String),source:steps[0].id,target:steps[1].id}]);
  expect(mutateWorkspace(w,create)).toBe(w);
  expect(() => mutateWorkspace(w,{...create,relativeTo:{...create.relativeTo,side:'after'}},undefined,template)).toThrow('编号');
  const manual = {...create,id:uuid(),typeId:null,relativeTo:{siblingId:create.id,side:'after' as const}};
  w=mutateWorkspace(w,manual);
  expect(w.tasks.filter(t=>t.parentId===projectId).slice(0,4).map(t=>t.id)).toEqual([peers[0].id,create.id,manual.id,peers[1].id]);
});
