import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { ServerResponse } from 'node:http';
import { packagePlan } from './workflow-package-plan.js';

const version = '1.0.0';
const archiveName = 'skill_platform-' + version + '.tar.gz';
const previewLimit = 1024 * 1024;
const workflowNames: Record<string, string> = {
  adsorption: '吸附结构构建', go: '几何优化（GO）', neb: '最小能量路径（NEB）',
  frequency: '振动频率', dimer: '过渡态搜索（Dimer）',
};
const skillNames: Record<string, string> = {
  'cu100-adsorption-workflow': 'Cu(100) 吸附结构',
  'vasp-go-workflow': 'VASP 几何优化', 'vtst-neb-workflow': 'VTST NEB 路径',
  'vasp-frequency-workflow': 'VASP 振动频率', 'vtst-dimer-workflow': 'VTST Dimer 搜索',
  'vasp-scientific-validator': 'VASP 计算校验', 'youngng-slurm-adapter': 'Young.ng 作业调度',
  'dft-run-provenance': '计算记录溯源', 'dft-workflow-manifest': 'DFT 流程清单',
  'workbench-study-config': 'Workbench 研究配置',
};
const pipelineNames: Record<string, string> = {
  cu100_co_adsorption_go: 'Cu(100) 表面共吸附结构优化',
  cu100_ts_frequency_audit: 'Cu(100) 过渡态频率核查',
  frequency_audit_only: '频率结果核查',
  one_body_reference_go: '单吸附物参考结构优化',
};
const documents = [
  { name: '原包说明', path: 'README.md' },
  { name: '1.0 版本说明', path: 'VERSION_1.0.md' },
];
const optionalDocuments = [
  { name: '工作台框架说明', path: 'FRAMEWORK.md' },
  { name: '原包部署记录', path: 'DEPLOYMENT_REPORT.md' },
];

export function workbenchPackage(dataDir: string) {
  async function packagePath(relative: string) {
    const path = join(await realpath(dataDir), 'workflow-packages', 'dft-skill-platform', version, relative);
    if (await realpath(path) !== path) throw Error('原包文件位置已改变。');
    return path;
  }

  async function definitions(section: string, filename: string, names: Record<string, string>) {
    const root = await packagePath(join('skill_platform', section));
    const dirs = await readdir(root, { withFileTypes: true });
    const items = [];
    for (const dir of dirs.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!dir.isDirectory() || !/^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(dir.name)) continue;
      const info = await lstat(join(root, dir.name, filename)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      if (info?.isFile()) items.push({
        id: dir.name, name: Object.hasOwn(names, dir.name) ? names[dir.name] : dir.name,
        path: [section, dir.name, filename].join('/'),
      });
    }
    return items;
  }

  async function index() {
    // The version directory is published as one unit, with both tree and verified archive.
    if (!(await lstat(await packagePath(archiveName))).isFile()) throw Error('本机流程包归档不可用。');
    const [workflows, skills, pipelineDir] = await Promise.all([
      definitions('workflows', 'workflow.yaml', workflowNames),
      definitions('skills', 'SKILL.md', skillNames),
      packagePath('skill_platform/pipelines'),
    ]);
    const pipelines = (await readdir(pipelineDir, { withFileTypes: true }))
      .filter(file => file.isFile() && /^[a-z0-9]+(?:[-_][a-z0-9]+)*\.yaml$/.test(file.name))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(file => {
        const id = file.name.slice(0, -5);
        return { id, name: Object.hasOwn(pipelineNames, id) ? pipelineNames[id] : id, path: 'pipelines/' + file.name };
      });
    const docs = [...documents];
    for (const doc of documents) {
      if (!(await lstat(await packagePath(join('skill_platform', doc.path)))).isFile())
        throw Error('本机流程包文档不可用。');
    }
    const tree = await packagePath('skill_platform');
    const rootFiles = await readdir(tree, { withFileTypes: true });
    for (const doc of optionalDocuments) {
      if (rootFiles.some(entry => entry.name === doc.path && entry.isFile())) docs.push(doc);
    }
    return { name: 'DFT Skill Platform / Workbench', version, source: 'young.ng:~/skill_platform', workflows, skills, pipelines, documents: docs };
  }

  async function readText(path: string) {
    const target = await packagePath(join('skill_platform', path));
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > previewLimit) throw Error('原包预览只支持 1 MiB 以内的文本文件。');
      const buffer = Buffer.alloc(info.size);
      let used = 0;
      while (used < buffer.length) {
        const { bytesRead } = await handle.read(buffer, used, buffer.length - used, used);
        if (!bytesRead) break;
        used += bytesRead;
      }
      return buffer.toString('utf8', 0, used);
    } finally { await handle.close(); }
  }

  async function preview(path: string) {
    const catalog = await index();
    if (![...catalog.documents, ...catalog.workflows, ...catalog.skills, ...catalog.pipelines].some(row => row.path === path))
      throw Error('请选择流程包中列出的文件。');
    return { path, text: await readText(path) };
  }

  async function plan(path: string) {
    const catalog = await index();
    const selected = [...catalog.workflows, ...catalog.pipelines].find(row => row.path === path);
    if (!selected) throw Error('请选择一个计算流程或组合方案。');
    return packagePlan(selected, readText);
  }

  async function download(res: ServerResponse) {
    const handle = await open(await packagePath(archiveName), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile() || !info.size) throw Error('本机流程包归档不可用。');
      res.writeHead(200, {
        'Content-Type': 'application/gzip', 'Content-Length': info.size,
        'Content-Disposition': 'attachment; filename="' + archiveName + '"', 'Cache-Control': 'no-store',
      });
      await pipeline(handle.createReadStream({ end: info.size - 1 }), res);
    } finally { await handle.close(); }
  }
  return { index, preview, plan, download };
}
