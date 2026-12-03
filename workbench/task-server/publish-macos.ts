import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execute = promisify(execFile);

// Node rename replaces an empty target directory. Darwin's exclusive rename never replaces a target,
// including one created by another program while ditto was copying to staging.
const publishExclusive = [
  'ObjC.bindFunction("renamex_np", ["int", ["char *", "char *", "unsigned int"]]);',
  'function run(args) { return $.renamex_np(args[0], args[1], 4); }',
].join('\n');

export async function publishExclusiveOnMac(source: string, target: string) {
  const result = await execute('/usr/bin/osascript',['-l','JavaScript','-e',publishExclusive,source,target],
    {timeout:15000, killSignal:'SIGKILL',maxBuffer:16384});
  if (result.stdout.trim() !== '0') throw Error('无法放入目标目录，请检查同名项目和目录权限。');
}
