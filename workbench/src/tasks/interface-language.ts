import english from './messages/en.json';
import traditional from './messages/zh-Hant.json';

export function preferredLanguage(preferences: readonly string[]) {
  for (const tag of preferences) {
    try {
      const locale = new Intl.Locale(tag);
      if (locale.language === 'en') return 'en';
      if (locale.language === 'zh') return locale.maximize().script === 'Hant' ? 'zh-Hant' : 'zh-Hans';
    } catch { /* Some embedded browsers supply invalid tags. Try the next preference. */ }
  }
  return 'en';
}

// Only application-authored interface strings are passed here. Task text and paths stay verbatim.
export const interfaceLanguage = preferredLanguage(navigator.languages?.length ? navigator.languages : [navigator.language]);
const catalogs: Record<string, Record<string, string>> = { en: english, 'zh-Hant': traditional };

export function ui(source: string, values: readonly unknown[] = []): string {
  const message = catalogs[interfaceLanguage]?.[source] ?? source;
  return values.length ? message.replace(/\{(\d+)\}/g, (_, index) => String(values[Number(index)])) : message;
}
