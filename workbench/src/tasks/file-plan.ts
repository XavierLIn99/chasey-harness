export interface FolderRef { host: string; path: string }
export interface IndexedFolder extends FolderRef { files: string[]; savedAt: string }
export interface SharedFolder { members: FolderRef[]; checkedAt: string }
export interface FolderIndex { locations: IndexedFolder[]; groups: SharedFolder[] }
export interface FileAction {
  kind: 'copy' | 'move' | 'delete';
  from: FolderRef; name: string;
  to?: FolderRef; targetName?: string;
}
export interface PlanPreview { token: string; rows: { action: FileAction; bytes: number; sha256: string; recovery?: string }[] }
export interface PlanReceipt { token: string; state: string; startedAt?: string; lines: string[]; actions: FileAction[]; indexNote?: string }
export const refKey = (ref: FolderRef) => JSON.stringify([ref.host, ref.path]);
export const refLabel = (ref: FolderRef) => (ref.host === 'local' ? '本机' : ref.host) + ' · ' + ref.path;
export const actionLabel = { copy: '复制', move: '移动', delete: '移入回收目录' };

export function splitAdvice(text: string) {
  const block = /```chasey-plan\s*\n([\s\S]*?)\n```/i.exec(text);
  if (block) {
    try {
      const suggestions: unknown = JSON.parse(block[1]);
      if (Array.isArray(suggestions)) return { text: text.replace(block[0], '').trim(), suggestions };
    } catch { /* Older or free-form replies remain readable. */ }
  }
  return { text, suggestions: [] };
}
export function adviceDraft(suggestions: unknown[], host: string, listing: import('./storage').DirectoryListing, saved: import('./storage').DirectoryListing[]) {
  const result: FileAction[] = [];
  const files = new Set(listing.entries.filter(e => e.kind === 'file').map(e => e.name));
  for (const suggestion of suggestions.slice(0, 100)) {
    const item = suggestion as Partial<FileAction> & { targetDirectory?: string };
    if (!item || !item.kind || !Object.hasOwn(actionLabel, item.kind) || !item.name || !files.delete(item.name)) continue;
    const a: FileAction = { kind: item.kind, from: { host, path: listing.path }, name: item.name };
    if (a.kind !== 'delete') {
      if (typeof item.targetName === 'string' && item.targetName && !item.targetName.includes('/')) a.targetName = item.targetName;
      const dir = item.targetDirectory;
      if (typeof dir === 'string' && !dir.startsWith('/') && !dir.split('/').includes('..')) {
        const path = dir === '.' || !dir ? listing.path : listing.path.replace(/\/$/, '') + '/' + dir;
        if (saved.some(s => s.path === path)) a.to = { host, path };
      }
    }
    result.push(a);
  }
  return result;
}
