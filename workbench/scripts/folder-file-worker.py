"""Run a single file operation inside one explicitly indexed directory."""
import base64
import hashlib
import json
import os
import stat
import sys
import tempfile

opts = json.loads(base64.b64decode(sys.argv[1]))
op = opts['op']
os.chdir(opts['path'])
name = opts.get('name', '')
if name and ('/' in name or name in ('.', '..') or '\0' in name):
    raise ValueError('文件名无效')

def identity(s):
    return [str(s.st_dev), str(s.st_ino), str(s.st_size), str(s.st_mtime_ns)]

def source():
    fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    f = os.fdopen(fd, 'rb')
    if not stat.S_ISREG(os.fstat(fd).st_mode):
        f.close()
        raise ValueError('仅支持普通文件')
    return f

def chunks(f):
    while True:
        data = f.read(1024 * 1024)
        if not data:
            return
        yield data

def inspect(stream=False):
    with source() as f:
        before = os.fstat(f.fileno())
        ident = identity(before)
        if 'identity' in opts and ident != opts['identity']:
            raise ValueError('文件已变化，请重新预览')
        digest = hashlib.sha256()
        for data in chunks(f):
            digest.update(data)
            if stream:
                sys.stdout.buffer.write(data)
        if identity(os.lstat(name)) != ident or identity(os.fstat(f.fileno())) != ident:
            raise ValueError('文件读取期间发生变化')
        return dict(identity=ident, sha256=digest.hexdigest(), bytes=before.st_size, mode=before.st_mode & 0o777)

def parent():
    s = os.stat('.')
    return [str(s.st_dev), str(s.st_ino)]

if 'parent' in opts and parent() != opts['parent']:
    raise ValueError('目录挂载或位置已变化，请重新预览')

result = {}
if op == 'probe-create':
    with open(os.open(name, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as f:
        f.write(opts['secret'])
elif op in ('probe-read', 'probe-remove'):
    try:
        with source() as f:
            ok = f.read(128) == opts['secret'].encode()
    except FileNotFoundError:
        ok = False
    if op == 'probe-remove':
        if not ok:
            raise ValueError('核验标记已变化，未清理 ' + name)
        os.unlink(name)
    result = dict(match=ok)
elif op == 'inspect':
    result = dict(inspect(), parent=parent())
elif op == 'target':
    if os.path.lexists(name):
        raise ValueError('目标已存在：' + name)
    if not os.access('.', os.W_OK | os.X_OK):
        raise PermissionError('目标目录不可写')
    result = dict(parent=parent())
elif op == 'stream':
    inspect(True)
    sys.exit(0)
elif op == 'receive':
    temp = tempfile.NamedTemporaryFile(dir='.', prefix='.chasey-transfer-', delete=False)
    try:
        with temp:
            digest = hashlib.sha256()
            size = 0
            for data in chunks(sys.stdin.buffer):
                temp.write(data)
                digest.update(data)
                size += len(data)
            if size != opts['bytes'] or digest.hexdigest() != opts['sha256']:
                raise ValueError('传输数据与预览校验值不一致')
            os.fchmod(temp.fileno(), opts['mode'] & 0o777)
            temp.flush()
            os.fsync(temp.fileno())
        os.link(temp.name, name)
    finally:
        os.unlink(temp.name)
elif op == 'recoverable-remove':
    if inspect()['sha256'] != opts['sha256']:
        raise ValueError('源文件已变化，请重新预览')
    # A private new directory gives the rename a unique, empty destination.
    os.mkdir(opts['recovery'], 0o700)
    dest = os.path.join(opts['recovery'], name)
    os.rename(name, dest)
    if identity(os.lstat(dest)) != opts['identity']:
        raise ValueError('文件发生并发变化，请核对回收目录：' + dest)
else:
    raise ValueError('未知操作')
print(json.dumps(result))
