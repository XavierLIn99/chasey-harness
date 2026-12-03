import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LocalAssistantCard, useLocalAssistant } from '../src/tasks/LocalAssistant';
import type { AssistantChoice, AssistantPreference } from '../src/tasks/assistant-choice';

const api = 'v1/assistant-preference';
const legacy = 'chasey.localAssistant.v1';
let close: (() => Promise<void>) | undefined;
beforeEach(() => { localStorage.clear(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); });
afterEach(async () => { await close?.(); close = undefined; vi.unstubAllGlobals(); localStorage.clear(); });

function fixture(initial: AssistantChoice | null = null) {
  let selection = initial;
  const refreshCodex = vi.fn(async () => {});
  const native = vi.fn(async () => true);
  vi.stubGlobal('webkit', {messageHandlers:{chaseyLocalAssistant:{postMessage:native}}});
  const request = vi.fn(async (path:string, data?: {selection:AssistantChoice; ifUnset?:true}): Promise<AssistantPreference> => {
    if (path !== api) throw Error('Unknown path');
    if (data && (!data.ifUnset || !selection)) selection = data.selection;
    return {selection};
  });
  return {request,refreshCodex,native};
}

async function mount(server: ReturnType<typeof fixture>) {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  const request = server.request as Parameters<typeof useLocalAssistant>[1];
  function Screen() {
    const assistant = useLocalAssistant(server.refreshCodex, request);
    return createElement(LocalAssistantCard,{assistant,runtime:null});
  }
  await act(async () => root.render(createElement(Screen)));
  close = async () => { await act(async () => root.unmount()); el.remove(); };
  async function choose(id:string) {
    await act(async () => {
      const select = el.querySelector('select')!;
      select.value = id; select.dispatchEvent(new Event('change',{bubbles:true}));
    });
  }
  return {el,choose};
}

it('starts without any provider or external probe, then remembers choosing and disabling Claude', async () => {
  const server = fixture();
  const ui = await mount(server);
  expect(ui.el.querySelector('select')!.value).toBe('');
  expect(server.refreshCodex).not.toHaveBeenCalled();
  expect(server.native).not.toHaveBeenCalled();
  await ui.choose('claude');
  expect(server.request).toHaveBeenCalledWith(api,{selection:{id:'claude'}});
  expect(server.native).toHaveBeenCalledWith({client:'claude', action:'check'});
  expect(ui.el.querySelector('select')!.value).toBe('claude');
  await ui.choose('none');
  expect(server.request).toHaveBeenCalledWith(api,{selection:{id:'none'}});
  expect(ui.el.querySelector('select')!.value).toBe('none');
  expect(server.native).toHaveBeenCalledTimes(1);
  expect(server.refreshCodex).not.toHaveBeenCalled();
});

it('migrates a saved explicit choice once and probes only that assistant', async () => {
  localStorage.setItem(legacy,'codex');
  const server = fixture();
  const ui = await mount(server);
  expect(server.request).toHaveBeenCalledWith(api,{selection:{id:'codex'},ifUnset:true});
  expect(server.refreshCodex).toHaveBeenCalledTimes(1);
  expect(ui.el.querySelector('select')!.value).toBe('codex');
  expect(localStorage.getItem(legacy)).toBeNull();
  await act(async()=>window.dispatchEvent(new Event('focus')));
  expect(server.request.mock.calls.filter(call=>call[1])).toHaveLength(1);
});

it('prefers an existing backend choice over a stale legacy selection from the browser', async () => {
  localStorage.setItem(legacy,'codex');
  const server = fixture({id:'none'});
  const ui = await mount(server);
  expect(ui.el.querySelector('select')!.value).toBe('none');
  expect(server.request).toHaveBeenCalledTimes(1);
  expect(server.native).not.toHaveBeenCalled();
  expect(server.refreshCodex).not.toHaveBeenCalled();
  expect(localStorage.getItem(legacy)).toBeNull();
});

it('shows and persists a named manual assistant without probing installed clients', async () => {
  const server = fixture();
  const ui = await mount(server);
  await ui.choose('custom');
  expect(server.request).toHaveBeenCalledTimes(1);
  const input = ui.el.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'Research helper');
    input.dispatchEvent(new Event('input',{bubbles:true}));
  });
  await act(async()=>ui.el.querySelector('form')!.dispatchEvent(new Event('submit',{cancelable:true,bubbles:true})));
  expect(server.request).toHaveBeenCalledWith(api,{selection:{id:'custom',name:'Research helper'}});
  expect(ui.el.querySelector('select')!.value).toBe('custom');
  expect(ui.el.textContent).toContain('Research helper 的会话');
  expect(server.refreshCodex).not.toHaveBeenCalled();
  expect(server.native).not.toHaveBeenCalled();
});

it('offers a retry after a preference read failure without running a provider', async () => {
  const server = fixture({id:'harness'});
  server.request.mockRejectedValueOnce(Error('Unavailable'));
  const ui = await mount(server);
  expect(ui.el.querySelector('select')!.disabled).toBe(true);
  expect(server.refreshCodex).not.toHaveBeenCalled();
  expect(server.native).not.toHaveBeenCalled();
  const retry = [...ui.el.querySelectorAll('button')].find(b => b.textContent === '重新读取设置')!;
  await act(async()=>retry.click());
  expect(ui.el.querySelector('select')!.value).toBe('harness');
  expect(server.native).toHaveBeenCalledWith({client:'harness',action:'check'});
});
