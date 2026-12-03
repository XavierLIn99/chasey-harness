"""Import human-visible chat turns from a selected local backup into Chasey."""
import argparse
from collections import Counter, deque
from contextlib import contextmanager
from datetime import datetime, timezone
import errno
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import signal
import sqlite3
import stat
import subprocess
import sys
import tarfile
import tempfile


MIB = 1024 * 1024
MAX_FILE = 512 * MIB
MAX_LINE = 32 * MIB
MAX_ARCHIVE = 16 * 1024 * MIB
MAX_ENTRIES = 150000
CODEX_FILE = re.compile(r'rollout-[^/]+\.jsonl$', re.I)
CLAW_FILE = re.compile(r'\.jsonl(?:$|\.(?:deleted\.|reset\.|pre-doctor-|imported-|bak-)[\w.:-]+$)', re.I)
CONTEXT = re.compile(r'^(?:<environment_context\b|<turn_aborted\b|<subagent_notification\b|<user_instructions\b|<permissions instructions>|# AGENTS\.md instructions for\b|\[OpenClaw runtime context\]|OpenClaw runtime context \(internal\):)', re.I)
TAR_EXTENSIONS = ('.tar.gz', '.tgz', '.tar')
SID = re.compile(r'^[\w.:-]{1,240}$')


def digest(value):
    return hashlib.sha256(value.encode('utf8', 'surrogatepass')).hexdigest()


def identifier(value):
    return value if isinstance(value, str) and SID.fullmatch(value) else None


def stamp(value):
    if isinstance(value, (int, float)):
        seconds = value / 1000 if value > 100000000000 else value
    elif isinstance(value, str):
        try:
            seconds = datetime.fromisoformat(value.replace('Z', '+00:00')).timestamp()
        except (ValueError, OverflowError, OSError):
            return 0
    else:
        return 0
    return int(seconds * 1000) if 0 < seconds < 253402300799 else 0


def display_text(content):
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        return '\n'.join(x if isinstance(x, str) else x['text'] for x in content
                         if isinstance(x, str) or isinstance(x, dict) and
                         x.get('type') in ('text', 'input_text', 'output_text') and isinstance(x.get('text'), str)).strip()
    return ''


def turn(record, source):
    kind = record.get('type')
    if source == 'codex' and kind == 'event_msg':
        inner = record.get('payload')
        if not isinstance(inner, dict):
            return None
        role = {'user_message': 'user', 'agent_message': 'assistant'}.get(inner.get('type'))
        content = inner.get('message')
    else:
        inner = record.get('payload') if source == 'codex' and kind == 'response_item' else record.get('message', record)
        if not isinstance(inner, dict) or inner.get('type') not in (None, 'message'):
            return None
        role = inner.get('role')
        content = inner.get('content', inner.get('text'))
    if role not in ('user', 'assistant'):
        return None
    text = display_text(content)
    if not text or role == 'user' and CONTEXT.match(text):
        return None
    return role, text


def regular_open(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    file = os.fdopen(fd, 'rb')
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        file.close()
        raise ValueError('所选项目不是普通文件。')
    return file


@contextmanager
def decompressed(stream, name, scratch):
    if not name.lower().endswith('.zst'):
        yield stream
        return
    try:
        from compression.zstd import ZstdError, ZstdFile
    except ImportError:
        # Older macOS Python can use the existing local zstd binary.
        binary = next((p for p in ('/opt/homebrew/bin/zstd', '/usr/local/bin/zstd', '/usr/bin/zstd') if os.access(p, os.X_OK)), None)
        if not binary:
            raise ImportError('读取 .zst 历史需要 Python 3.14 或本机 zstd。')
        with tempfile.TemporaryFile(dir=scratch) as compressed:
            shutil.copyfileobj(stream, compressed)
            compressed.seek(0)
            with subprocess.Popen([binary, '-qdc', '-M256MB'], stdin=compressed, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as process:
                try:
                    yield process.stdout
                    if process.wait():
                        raise ValueError('Zstandard 归档损坏。')
                finally:
                    process.stdout.close()
                    if process.poll() is None:
                        process.kill()
    else:
        try:
            with ZstdFile(stream, 'rb') as uncompressed:
                yield uncompressed
        except ZstdError as error:
            raise ValueError('Zstandard 归档损坏。') from error


def transcript_path(name, source, explicit=False):
    name = name.replace(os.sep, '/')
    p = PurePosixPath(name)
    if p.is_absolute() or '..' in p.parts:
        return False
    if source == 'codex':
        return bool(CODEX_FILE.fullmatch(p.name)) or explicit and p.name.lower().endswith(('.jsonl', '.json', '.ndjson'))
    if '.trajectory.' in p.name or '.codex-app-server.' in p.name or CODEX_FILE.fullmatch(p.name):
        return False
    return bool(CLAW_FILE.search(p.name)) or explicit and p.name.lower().endswith(('.json', '.ndjson'))


def in_store(name, source):
    parts = PurePosixPath(name).parts
    if not parts or '..' in parts or PurePosixPath(name).is_absolute():
        return False
    if source == 'codex':
        return bool(CODEX_FILE.fullmatch(parts[-1]) and ('sessions' in parts[:-1] or 'archived_sessions' in parts[:-1]))
    return any(p in ('sessions', 'session-sqlite-import-archive') for p in parts[:-1]) and transcript_path(name, source)


class Importer:
    def __init__(self, source, root, scratch):
        self.source, self.root, self.scratch = source, root, scratch
        self.db = sqlite3.connect(str(scratch / 'import.sqlite'))
        self.db.executescript("""
            CREATE TABLE sessions(id TEXT PRIMARY KEY,name TEXT,modified INTEGER);
            CREATE TABLE turns(sid TEXT,identity TEXT,role TEXT,text TEXT,time INTEGER,pos INTEGER,
                               PRIMARY KEY(sid,identity));
        """)
        self.stats = dict(imported=0, duplicates=0, skipped=0, messages=0, candidates=0,
                          emptySessions=0, duplicateRecords=0, malformedRecords=0, unreadableFiles=0,
                          unsupportedFiles=0, ignoredEntries=0, oversizedFiles=0)
        self.registered = set()

    def register(self, sid, name, modified):
        unique = sid, name, modified
        if unique in self.registered:
            return
        self.registered.add(unique)
        # The file name is display-only. It is never used to construct a path.
        name = re.sub(r'[\x00-\x1f\x7f]', '', name)[:280] or self.source
        self.db.execute("""INSERT INTO sessions VALUES(?,?,?) ON CONFLICT(id) DO UPDATE
            SET modified=max(modified,excluded.modified)""", (sid, name, modified))

    def reader(self, stream, name, origin, mtime):
        sid = 'file-' + digest(origin)
        per_file = Counter()
        recent = deque(maxlen=16)
        seen_any = False

        def consume(raw, seq):
            nonlocal sid, seen_any
            if not isinstance(raw, dict):
                return
            if self.source == 'openclaw' and isinstance(raw.get('event'), dict) and identifier(raw.get('session_id')):
                key = raw['session_id']
                record = raw['event']
                label = 'OpenClaw · ' + key
                if isinstance(raw.get('seq'), int) and 0 <= raw['seq'] < 2 ** 63:
                    seq = raw['seq']
            else:
                record = raw
                if self.source == 'codex' and record.get('type') == 'session_meta' and isinstance(record.get('payload'), dict):
                    sid = identifier(record['payload'].get('id')) or sid
                elif self.source == 'openclaw' and record.get('type') == 'session':
                    sid = identifier(record.get('id')) or sid
                key, label = sid, name
            if record.get('type') in ('session', 'session_meta'):
                self.register(key, label, mtime)
                seen_any = True
            message = turn(record, self.source)
            if not message:
                return
            role, content = message
            fingerprint = digest(role + '\0' + content)
            mirror = record.get('type') == 'event_msg'
            if self.source == 'codex':
                twin = (fingerprint, not mirror)
                if twin in recent:
                    recent.remove(twin)
                    return
                recent.append((fingerprint, mirror))
            self.register(key, label, mtime)
            seen_any = True
            msg_id = identifier(record.get('id')) if self.source == 'openclaw' else None
            # The same UUID in older repaired exports may carry revised text.
            # Keep both variants. Repeated identical turns within a chat keep their ordinal.
            per_file[(key, fingerprint)] += 1
            identity = (msg_id or str(per_file[(key, fingerprint)])) + ':' + fingerprint
            inner = record.get('message')
            clock = stamp(record.get('timestamp')) or (stamp(inner.get('timestamp')) if isinstance(inner, dict) else 0) or stamp(raw.get('created_at'))
            changed = self.db.execute('INSERT OR IGNORE INTO turns VALUES(?,?,?,?,?,?)',
                                      (key, identity, role, content, clock, seq)).rowcount
            self.stats['duplicateRecords'] += 1 - changed

        if name.lower().endswith('.json'):
            data = stream.read(MAX_LINE + 1)
            if len(data) > MAX_LINE:
                raise OverflowError()
            doc = json.loads(data)
            if isinstance(doc, dict):
                doc = next((doc[k] for k in ('messages', 'entries', 'events', 'records', 'history') if isinstance(doc.get(k), list)), [doc])
            if isinstance(doc, list):
                for seq, row in enumerate(doc):
                    consume(row, seq)
        else:
            total, seq = 0, 0
            while True:
                line = stream.readline(MAX_LINE + 1)
                if not line:
                    break
                total += len(line)
                if total > MAX_FILE or len(line) > MAX_LINE:
                    raise OverflowError()
                if line.strip():
                    try:
                        row = json.loads(line)
                    except (ValueError, UnicodeError, RecursionError):
                        self.stats['malformedRecords'] += 1
                    else:
                        consume(row, seq)
                seq += 1
        if not seen_any:
            self.stats['skipped'] += 1

    def handle(self, stream, name, origin, mtime, size):
        self.stats['candidates'] += 1
        if size > MAX_FILE:
            self.stats['oversizedFiles'] += 1
            self.stats['skipped'] += 1
            return
        with self.db:
            self.db.execute('SAVEPOINT file_read')
            try:
                with decompressed(stream, name, self.scratch) as data:
                    self.reader(data, name, origin, mtime)
            except (ValueError, EOFError, UnicodeError, OverflowError, ImportError, RecursionError, OSError) as error:
                self.db.execute('ROLLBACK TO file_read')
                self.registered.clear()
                flag = 'oversizedFiles' if isinstance(error, OverflowError) else 'unsupportedFiles' if isinstance(error, ImportError) else 'unreadableFiles'
                self.stats[flag] += 1
                self.stats['skipped'] += 1
            self.db.execute('RELEASE file_read')

    def sqlite_events(self, name, mtime):
        # Only standard transcript tables in an isolated private copy. No attached databases.
        db = sqlite3.connect((self.scratch / name).as_uri() + '?mode=ro', uri=True)
        try:
            db.execute('PRAGMA trusted_schema=OFF')
            db.execute('PRAGMA query_only=ON')
            schema = db.execute("SELECT sql FROM sqlite_schema WHERE type='table' AND name='transcript_events'").fetchone()
            if not schema or not re.match(r'^CREATE TABLE\s', schema[0], re.I):
                raise ValueError('未找到聊天事件表。')
            with tempfile.TemporaryFile(dir=self.scratch) as spool:
                size = 0
                for sid, seq, event, created in db.execute('SELECT session_id,seq,event_json,created_at FROM transcript_events ORDER BY session_id,seq'):
                    try:
                        row = json.dumps(dict(session_id=sid, seq=seq, event=json.loads(event), created_at=created), ensure_ascii=True).encode() + b'\n'
                    except (TypeError, ValueError, RecursionError):
                        self.stats['malformedRecords'] += 1
                        continue
                    size += len(row)
                    if size > MAX_FILE:
                        raise OverflowError()
                    spool.write(row)
                spool.seek(0)
                self.handle(spool, '当前数据库聊天事件.jsonl', name, mtime, size)
        finally:
            db.close()

    def archive(self, path, prefix):
        database, total = None, 0
        with regular_open(path) as raw, tarfile.open(fileobj=raw, mode='r|*') as tar:
            for index, member in enumerate(tar):
                total += member.size
                if index >= MAX_ENTRIES or total > MAX_ARCHIVE:
                    raise ValueError('压缩包超过导入上限。')
                name, parts = member.name, PurePosixPath(member.name).parts
                if not member.isfile() or not parts or '..' in parts or PurePosixPath(name).is_absolute():
                    continue
                if in_store(name, self.source):
                    with tar.extractfile(member) as stream:
                        self.handle(stream, parts[-1], prefix + '/' + name, stamp(member.mtime), member.size)
                elif self.source == 'openclaw' and len(parts) >= 4 and parts[-4] == 'agents' and parts[-2] == 'agent' and parts[-1] in ('openclaw-agent.sqlite', 'openclaw-agent.sqlite-wal'):
                    if member.size > MAX_FILE:
                        self.stats['oversizedFiles'] += 1
                        self.stats['skipped'] += 1
                        continue
                    # Preserve database and WAL names locally. Never use a member path as an output path.
                    local = 'snapshot-' + digest('/'.join(parts[:-1])) + '.sqlite'
                    if parts[-1].endswith('-wal'):
                        local += '-wal'
                    else:
                        if database is None:
                            database = {}
                        database[local] = stamp(member.mtime)
                    with tar.extractfile(member) as stream, (self.scratch / local).open('wb') as dest:
                        shutil.copyfileobj(stream, dest)
                else:
                    self.stats['ignoredEntries'] += 1
        for local, mtime in (database or {}).items():
            try:
                self.sqlite_events(local, mtime)
            except (sqlite3.Error, ValueError, OverflowError):
                self.stats['unreadableFiles'] += 1
                self.stats['skipped'] += 1
            finally:
                for ext in ('', '-wal', '-shm'):
                    (self.scratch / (local + ext)).unlink(missing_ok=True)

    def load(self, path):
        wanted_directory = path.is_dir()
        if not wanted_directory:
            self.load_file(path, path.name, True)
            return
        count = 0
        for base, folders, names in os.walk(path, followlinks=False):
            if len(Path(base).relative_to(path).parts) > 10:
                folders[:] = []
                continue
            source_folder = '.codex' if self.source == 'codex' else '.openclaw'
            folders[:] = sorted(f for f in folders if (not f.startswith('.') or f == source_folder)
                                and f not in ('node_modules', '__pycache__') and not (Path(base) / f).is_symlink())
            for name in sorted(names):
                count += 1
                if count > MAX_ENTRIES:
                    raise ValueError('目录中的文件数量超过导入上限。')
                item = Path(base) / name
                if item.is_symlink() or not item.is_file() or name.startswith('.'):
                    continue
                relative = item.relative_to(path).as_posix()
                if (name.lower().endswith(TAR_EXTENSIONS) or in_store(relative, self.source) or
                    self.source == 'codex' and CODEX_FILE.fullmatch(name) or
                    self.source == 'openclaw' and (name == '当前数据库聊天事件.jsonl' or
                        (len(item.relative_to(path).parts) == 1 or path.name in ('sessions', 'session-sqlite-import-archive')) and transcript_path(name, self.source))):
                    self.load_file(item, relative, False)

    def load_file(self, path, origin, explicit):
        if path.name.lower().endswith(TAR_EXTENSIONS):
            self.archive(path, origin)
        elif transcript_path(path.name, self.source, explicit):
            with regular_open(path) as stream:
                info = os.fstat(stream.fileno())
                self.handle(stream, path.name, origin, stamp(info.st_mtime), info.st_size)
        else:
            self.stats['unsupportedFiles'] += 1
            self.stats['skipped'] += 1

    def publish(self):
        for sid, name, mtime in self.db.execute('SELECT id,name,modified FROM sessions'):
            staged = Path(tempfile.mkdtemp(dir=self.scratch))
            key = hashlib.sha256((self.source + '\0' + sid + '\0').encode())
            rows = self.db.execute('SELECT role,text FROM turns WHERE sid=? ORDER BY CASE WHEN time=0 THEN 1 ELSE 0 END,time,pos,rowid', (sid,))
            count = 0
            with (staged / 'messages.jsonl').open('wb') as output:
                for role, content in rows:
                    row = (json.dumps(dict(role=role, content=content), ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf8', 'backslashreplace')
                    key.update(row)
                    output.write(row)
                    count += 1
                size = output.tell()
            if not count:
                self.stats['emptySessions'] += 1
                self.stats['skipped'] += 1
                continue
            date = datetime.fromtimestamp(mtime / 1000, tz=timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')
            meta = dict(name=name, bytes=size, modifiedAt=date, messageCount=count, sessionId=sid)
            (staged / 'meta.json').write_text(json.dumps(meta, ensure_ascii=True), encoding='utf8')
            try:
                staged.rename(self.root / key.hexdigest())
            except OSError as e:
                if e.errno not in (errno.ENOTEMPTY, errno.EEXIST):
                    raise
                self.stats['duplicates'] += 1
            else:
                self.stats['imported'] += 1
                self.stats['messages'] += count
        return self.stats


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', choices=['openclaw', 'codex'], required=True)
    parser.add_argument('--path', type=Path, required=True)
    parser.add_argument('--dest', type=Path, required=True)
    args = parser.parse_args()
    if not args.path.is_absolute() or args.path.is_symlink() or not args.path.exists():
        parser.error('请提供实际存在的本机文件或目录绝对路径。')
    os.umask(0o077)
    root = args.dest / args.source
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root, prefix='.import-') as temporary:
        importer = Importer(args.source, root, Path(temporary))
        try:
            importer.load(args.path)
            result = importer.publish()
            print(json.dumps(result))
        finally:
            importer.db.close()


if __name__ == '__main__':
    # Allow a timed-out app invocation to close its private scratch copies.
    def terminate(signum, _frame):
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, terminate)
    try:
        main()
    except (OSError, sqlite3.Error, tarfile.TarError, EOFError, ValueError) as error:
        print('备份导入未完成，请检查文件格式、访问权限和剩余空间。' if not isinstance(error, ValueError)
              else '备份导入未完成，所选文件不符合导入条件。', file=sys.stderr)
        sys.exit(1)
