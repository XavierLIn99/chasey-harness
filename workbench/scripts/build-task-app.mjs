import { execFileSync } from 'node:child_process';
import { access, lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import release from '../src/tasks/release.json' with { type: 'json' };

if (process.platform !== 'darwin') throw new Error('此 App 仅适用于 macOS。');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, 'outputs/macos');
const name = '追追任务管理';
const bundle = name + '.app';
const identifier = 'local.chasey.compute.launcher';
const executable = 'Chasey';
const service = join(root, 'scripts/task-service.mjs');
const builtApp = join(output, bundle);

function plistValue(app, key) {
  return execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim();
}

function verify(app) {
  if (plistValue(app, 'CFBundleIdentifier') !== identifier || plistValue(app, 'CFBundleExecutable') !== executable)
    throw new Error('应用包与追追独立窗口版不符。');
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', app]);
}

// Stage on the same volume. Keep the previous bundle until the new copy has been verified and moved.
async function publish(directory, prepare) {
  await mkdir(directory, { recursive: true });
  const stage = await mkdtemp(join(directory, '.chasey-build-'));
  const candidate = join(stage, bundle);
  const target = join(directory, bundle);
  const backup = join(stage, 'previous.app');
  let preserveBackup = false;
  try {
    await prepare(candidate, stage);
    verify(candidate);
    const previous = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (previous) {
      if (!previous.isDirectory() || plistValue(target, 'CFBundleIdentifier') !== identifier)
        throw new Error('目标位置已有其他应用，请先检查：' + target);
      await rename(target, backup);
      preserveBackup = true;
    }
    try { await rename(candidate, target); }
    catch (error) {
      if (previous) { await rename(backup, target); preserveBackup = false; }
      throw error;
    }
    preserveBackup = false;
    console.log(target);
  } finally {
    if (!preserveBackup) await rm(stage, { recursive: true, force: true });
    else console.error('旧版已保留在 ' + backup);
  }
}

async function build(app, stage) {
  await access(join(root, 'dist-tasks/tasks.html'));
  await access(join(root, 'task-dist/server.mjs'));
  let node = process.execPath;
  for (const candidate of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
    if (await realpath(candidate).catch(() => '') === await realpath(node)) { node = candidate; break; }
  }
  const contents = join(app, 'Contents');
  await mkdir(join(contents, 'MacOS'), { recursive: true });
  await mkdir(join(contents, 'Resources'));
  const plist = {
    CFBundleIdentifier: identifier, CFBundleName: name, CFBundleDisplayName: name,
    CFBundleExecutable: executable, CFBundlePackageType: 'APPL', CFBundleInfoDictionaryVersion: '6.0',
    CFBundleShortVersionString: release.version, CFBundleVersion: release.build, CFBundleIconFile: 'Chasey.icns',
    CFBundleDevelopmentRegion: 'zh_CN', CFBundleLocalizations: ['zh_CN'], LSMinimumSystemVersion: '12.0',
    LSApplicationCategoryType: 'public.app-category.productivity', NSHighResolutionCapable: true,
    NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
    ChaseyNode: node, ChaseyService: service,
  };
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', join(contents, 'Info.plist'), '-'], { input: JSON.stringify(plist) });
  execFileSync('/usr/bin/sips', ['-s', 'format', 'icns', join(root, 'public/icons/icon128.png'), '--out', join(contents, 'Resources/Chasey.icns')]);
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
  execFileSync('/usr/bin/xcrun', ['swiftc', '-parse-as-library', '-swift-version', '5', '-O', '-target', arch + '-apple-macosx12.0',
    '-module-cache-path', join(stage, 'swift-cache'), join(root, 'scripts/macos/ChaseyApp.swift'), join(root, 'scripts/macos/LocalAssistantBridge.swift'),
    '-o', join(contents, 'MacOS', executable)], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', app], { stdio: 'inherit' });
}

if (process.argv[2] === '--install') {
  verify(builtApp);
  await publish(join(homedir(), 'Applications'), async app => {
    execFileSync('/usr/bin/ditto', [builtApp, app]);
  });
} else {
  await publish(output, build);
  await writeFile(join(output, '使用说明.txt'), [
    name, '', '双击 App，在追追窗口中打开任务画布。后台继续维护已启用的超算连接。',
    '本机安装：node scripts/build-task-app.mjs --install',
    '停止后台：双击项目目录中的“停止任务画布.command”。',
    '运行此 App 需要保留本机 Node 和项目目录：' + root,
    '任务数据：' + join(root, '.task-data'), '',
  ].join('\n'));
}
