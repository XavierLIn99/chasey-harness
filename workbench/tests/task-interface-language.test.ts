import { describe, expect, it, vi } from 'vitest';
import english from '../src/tasks/messages/en.json';
import traditional from '../src/tasks/messages/zh-Hant.json';
import { preferredLanguage } from '../src/tasks/interface-language';

describe('device language', () => {
  it('uses the first supported preference, respects scripts, and falls back to English', () => {
    expect(preferredLanguage(['fr', 'zh-HK'])).toBe('zh-Hant');
    expect(preferredLanguage(['zh-Hans-TW', 'en'])).toBe('zh-Hans');
    expect(preferredLanguage(['bad_tag', 'en-GB', 'zh'])).toBe('en');
    expect(preferredLanguage(['ja'])).toBe('en');
  });
  it('keeps catalogs aligned and preserves placeholders', () => {
    expect(Object.keys(english).sort()).toEqual(Object.keys(traditional).sort());
    for (const [key, value] of Object.entries(english)) {
      expect(value.trim()).not.toBe('');
      expect(value.match(/\{\d+\}/g)?.sort()).toEqual(key.match(/\{\d+\}/g)?.sort());
    }
  });
  it('formats English controls without modifying interpolated text', async () => {
    const languages = navigator.languages;
    try {
      Object.defineProperty(navigator, 'languages', {configurable:true, value:['en-US']});
      vi.resetModules();
      const {ui} = await import('../src/tasks/interface-language');
      expect(ui('课题管理')).toBe('Research projects');
      expect(ui('{0}，{1} 台，筛选主机', ['实验', 2])).toContain('实验');
    } finally {
      Object.defineProperty(navigator, 'languages', {configurable:true, value:languages});
      vi.resetModules();
    }
  });
});
