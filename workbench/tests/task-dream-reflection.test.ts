// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { reflectOnEvidence, reflectionInput } from '../task-server/dream-reflection';
import { codexText } from '../task-server/codex-text';

vi.mock('../task-server/codex-text', () => ({ codexText: vi.fn() }));
const selected = reflectionInput.parse({kind:'workflow', excerpts:[{role:'user', text:'请核对 POSCAR 中的固定原子。'}]});

it('sends the selected excerpts with numbered citations and preserves uncertainty in the proposal', async () => {
  const proposal = {purpose:'核对原子约束', steps:['检查固定原子〔1〕'], checks:[], questions:['力阈值未给出。']};
  vi.mocked(codexText).mockResolvedValueOnce(JSON.stringify(proposal));
  expect(await reflectOnEvidence('local-codex', selected, new AbortController().signal)).toEqual(proposal);
  const prompt = vi.mocked(codexText).mock.lastCall![1];
  expect(JSON.parse(prompt.split('\n').at(-1)!)).toEqual({kind:'workflow',excerpts:[{n:1,...selected.excerpts[0]}]});
  expect(reflectionInput.safeParse({...selected,path:'/work/private'}).success).toBe(false);
});

it('keeps a broken or failed response out of the editor and hides process output', async () => {
  vi.mocked(codexText).mockResolvedValueOnce('unstructured reply').mockRejectedValueOnce(new Error('private text from process'));
  await expect(reflectOnEvidence('local-codex', selected, new AbortController().signal)).rejects.toThrow('格式');
  await expect(reflectOnEvidence('local-codex', selected, new AbortController().signal)).rejects.toThrow('检查本机登录');
});
