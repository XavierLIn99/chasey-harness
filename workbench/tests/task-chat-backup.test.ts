// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

const importer = fileURLToPath(new URL('../scripts/chat-backup-reader.py', import.meta.url));
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'chasey-chat-import-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function run(source: string, path: string) {
  const json = execFileSync('python3', [importer, '--path', path, '--source', source, '--dest', join(root, 'data')], { encoding: 'utf8' });
  return JSON.parse(json);
}
function lines(rows: unknown[]) { return rows.map(row => JSON.stringify(row)).join('\n'); }
function messages(source: string) {
  const dir = join(root, 'data', source);
  return readdirSync(dir).filter(id => /^[a-f0-9]{64}$/.test(id)).map(id => {
    const meta = JSON.parse(readFileSync(join(dir, id, 'meta.json'), 'utf8'));
    const raw = readFileSync(join(dir, id, 'messages.jsonl'), 'utf8');
    expect(meta.bytes).toBe(Buffer.byteLength(raw));
    return { id: meta.sessionId, rows: raw.trim().split('\n').map(row => JSON.parse(row)) };
  });
}

it('merges historical OpenClaw copies and database exports by session and record, preserving distinct sessions', () => {
  const input = join(root, 'sessions');
  mkdirSync(input);
  const start = { type: 'session', id: 'original' };
  const question = { type: 'message', id: 'q', message: { role: 'user', content: '读取结构' } };
  const answer = { type: 'message', id: 'a', message: { role: 'assistant', content: [{ type: 'thinking', text: 'private' }, { type: 'text', text: '完成' }] } };
  writeFileSync(join(input, 'copy.jsonl.bak-1234-5678'), lines([start, question]));
  writeFileSync(join(input, 'export.jsonl.imported-123456'), lines([start, question, answer, { type: 'message', message: { role: 'toolResult', content: 'private' } }]));
  writeFileSync(join(input, 'database.jsonl'), lines([{ session_id: 'original', seq: 2, event: answer }]));
  writeFileSync(join(input, 'another.jsonl'), lines([{ ...start, id: 'different' }, question, answer]));
  writeFileSync(join(input, 'original.trajectory.jsonl.deleted.123'), lines([start, { role: 'user', content: 'private logs' }]));
  expect(run('openclaw', input)).toMatchObject({ imported: 2, messages: 4, skipped: 0 });
  const rows = messages('openclaw');
  expect(rows.map(chat => chat.id).sort()).toEqual(['different', 'original']);
  for (const chat of rows) expect(chat.rows).toEqual([{ role: 'user', content: '读取结构' }, { role: 'assistant', content: '完成' }]);
  expect(run('openclaw', input)).toMatchObject({ imported: 0, duplicates: 2, messages: 0 });
});

it('excludes Codex context-only rollouts and preserves repeated turns but collapses event mirrors', () => {
  const input = join(root, 'archived_sessions');
  mkdirSync(input);
  const head = { type: 'session_meta', payload: { id: 'real' } };
  const event = { type: 'event_msg', payload: { type: 'user_message', message: '试一下' } };
  const response = { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '试一下' }] } };
  writeFileSync(join(input, 'rollout-one.jsonl'), lines([head, event, response, event, response]));
  writeFileSync(join(input, 'rollout-empty.jsonl'), lines([{ ...head, payload: { id: 'empty' } }, { ...event, payload: { type: 'user_message', message: '<turn_aborted>control</turn_aborted>' } }]));
  expect(run('codex', input)).toMatchObject({ imported: 1, emptySessions: 1, messages: 2, skipped: 1 });
  expect(messages('codex')[0].rows.map(m => m.content)).toEqual(['试一下', '试一下']);
});

it('imports only the matching source from a mixed archive and ignores traversal names and configuration', () => {
  const tar = join(root, 'mixed.tar.gz');
  const codex = lines([{ type: 'session_meta', payload: { id: 'codex' } }, { type: 'event_msg', payload: { type: 'user_message', message: 'Codex' } }]);
  const claw = lines([{ type: 'session', id: 'claw' }, { type: 'message', id: 'c1', message: { role: 'user', content: 'OpenClaw' } }]);
  const members = {
    'agents/main/agent/codex-home/sessions/2026/12/01/rollout-a.jsonl': codex,
    'agents/main/session-sqlite-import-archive/record.jsonl.imported-123': claw,
    '../sessions/rollout-escape.jsonl': codex.replace(/codex/g, 'outside'),
    'agents/main/agent/config.jsonl': claw.replace(/claw/g, 'config'),
  };
  const makeArchive = [
    'import io,json,sys,tarfile',
    'with tarfile.open(sys.argv[1], "w:gz") as archive:',
    ' for name,content in json.load(sys.stdin).items():',
    '  data=content.encode()',
    '  entry=tarfile.TarInfo(name)',
    '  entry.size=len(data)',
    '  archive.addfile(entry,io.BytesIO(data))',
  ].join('\n');
  execFileSync('python3', ['-c', makeArchive, tar], { input: JSON.stringify(members) });
  expect(run('codex', tar)).toMatchObject({ imported: 1, messages: 1 });
  expect(run('openclaw', tar)).toMatchObject({ imported: 1, messages: 1 });
  expect(messages('codex')[0].id).toBe('codex');
  expect(messages('openclaw')[0].id).toBe('claw');
});
