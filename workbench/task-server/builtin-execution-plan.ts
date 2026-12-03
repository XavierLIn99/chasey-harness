import { createHash } from 'node:crypto';
import type { ExecutionPlan } from '../src/tasks/execution-plans.js';

const script = String.raw`import json
import math
import re
from pathlib import Path

path = Path("OSZICAR")
if not path.is_file():
    raise SystemExit("当前工作目录没有 OSZICAR，请选择包含该输出的本机计算目录。")

number = r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[EeDd][+-]?\d+)?"
summary = re.compile(r"^\s*(\d+)\s+F\s*=.*?\bE0\s*=\s*(" + number + r")(?=\s|$)")
last = None
with path.open(encoding="utf-8", errors="replace") as stream:
    for line in stream:
        match = summary.search(line) if line.endswith("\n") else None
        if match:
            energy = float(match[2].upper().replace("D", "E"))
            if math.isfinite(energy):
                last = {"ionic_step": int(match[1]), "energy_eV": energy}

if last is None:
    raise SystemExit("OSZICAR 中尚未找到完整的离子步 E0 记录。")
print(json.dumps(last, ensure_ascii=False, allow_nan=False))
`;

export const builtinExecutionPlan: ExecutionPlan = {
  id: '412815b8-7491-443c-b7d8-8cfbf601ff94',
  scope: 'general',
  versions: [{
    version: 1, title: '读取 VASP 最近离子步与能量', filename: 'read_oszicar.py',
    description: '在包含 OSZICAR 的计算目录运行，提取最近一条完整离子步的步号与 E0（eV），以 JSON 输出。',
    script, runner: 'python', note: '追追内置的只读示例。', basisTasks: [],
    sha256: createHash('sha256').update(script).digest('hex'),
    createdAt: '2026-12-02T00:00:00.000Z',
  }],
};
