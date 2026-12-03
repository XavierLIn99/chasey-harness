import type {
  WorkflowDraft,
  WorkflowEvidence,
  WorkflowPreview,
  WorkflowSession,
} from '../src/tasks/workflow-library.js';

interface Pattern {
  key: string;
  title: string;
  kind: WorkflowDraft['kind'];
  step: string;
}
interface Method extends Pattern {
  subject: RegExp;
  detail: RegExp;
}
interface Example {
  evidence: WorkflowEvidence;
  normalized: string;
}
interface Group {
  pattern: Pattern;
  sessions: Map<string, Example[]>;
}

// Each known method needs a subject AND a concrete operation/detail in the same source sentence.
const methods: Method[] = [
  {
    key: 'force-convergence',
    step: '结合结构约束，核对当前几何优化的原子受力与收敛要求。',
    title: '检查原子受力与收敛情况',
    kind: 'workflow',
    subject: /受力|原子力|最大力|force|EDIFFG/i,
    detail:
      /收敛|阈值|可动原子|固定原子|约束|POSCAR|OUTCAR|converg|threshold|tolerance|movable|constraint/i,
  },
  {
    key: 'neb-mapping',
    step: '对照 NEB 两个端点的结构，核对原子编号与对应关系。',
    title: '核对 NEB 端点的原子对应关系',
    kind: 'workflow',
    subject: /NEB|端点|末态|终态|endpoint/i,
    detail:
      /原子(?:顺序|映射|编号|对应)|对齐|周期性映射|atom (?:order|mapping)|align/i,
  },
  {
    key: 'neb-interpolation',
    step: '确定本次 NEB 路径的起点、终点以及所用的插值方法。',
    title: '核对 NEB 初始路径的插值方法',
    kind: 'workflow',
    subject: /NEB|端点|初末态|endpoint/i,
    detail: /IDPP|插值|interpolat/i,
  },
  {
    key: 'neb-profile',
    step: '读取 NEB 各图像的能量，整理路径的能量变化或势垒。',
    title: '整理 NEB 路径的能量与势垒',
    kind: 'workflow',
    subject: /\bNEB\b|nebresults|各像|每[个张]图像/i,
    detail: /势垒|能垒|能量曲线|barrier|energy profile/i,
  },
  {
    key: 'mode-animation',
    step: '选取要查看的振动模式，按来源示例导出动画或多帧轨迹。',
    title: '导出振动模式与动画',
    kind: 'workflow',
    subject: /振动|虚频|振频|vibrat|imaginary mode/i,
    detail: /动画|多帧|轨迹|\.xyz\b|animat|trajectory/i,
  },
  {
    key: 'restart-geometry',
    step: '提取上一轮计算的结构，作为接续计算的起点。',
    title: '从已有结构接续计算',
    kind: 'workflow',
    subject: /CONTCAR|最后一帧|last (?:geometry|frame)/i,
    detail: /续算|重启|接着优化|重新优化|接续|转.{0,8}POSCAR|restart|continu/i,
  },
  {
    key: 'pseudo-species',
    step: '按照结构文件中的元素顺序，核对所配赝势的次序。',
    title: '按结构元素顺序核对或生成赝势',
    kind: 'workflow',
    subject: /POTCAR|赝势|pseudopotential/i,
    detail: /元素顺序|原子顺序|物种顺序|按.{0,15}POSCAR|order|species/i,
  },
  {
    key: 'adsorbate-frequency',
    step: '设置基底原子的位置约束后进行频率计算。',
    title: '设置频率计算中的基底约束',
    kind: 'workflow',
    subject: /频率|振动|frequenc|vibrat/i,
    detail:
      /固定(?:所有|底层)?(?:铜|基底|Cu)|固定.{0,8}基底|只.{0,6}(?:放开|振动).{0,7}吸附物|fix.{0,10}(?:slab|substrate|Cu)/i,
  },
  {
    key: 'bader-fragments',
    step: '按选定的吸附物或原子片段汇总 Bader 电荷。',
    title: '汇总吸附物或片段的 Bader 电荷',
    kind: 'workflow',
    subject: /Bader|ACF\.dat/i,
    detail: /片段|吸附物|电荷转移|fragment|adsorbate|charge transfer/i,
  },
  {
    key: 'md-trajectory',
    step: '对照分子动力学轨迹，提取所记录的温度或能量指标。',
    title: '从分子动力学轨迹检查温度或能量',
    kind: 'workflow',
    subject: /分子动力学|\bMD\b|动力学轨迹|molecular dynamics/i,
    detail: /温度|能量漂移|temperature|energy drift/i,
  },
  {
    key: 'geometry-export',
    step: '从计算输出或轨迹中选定结构，导出需要的帧。',
    title: '从计算轨迹导出指定结构帧',
    kind: 'workflow',
    subject: /OUTCAR|XDATCAR|轨迹|trajectory/i,
    detail: /CIF|\.xyz\b|多帧|指定帧|第.{1,4}帧|最后一帧|last frame/i,
  },
];
const domain =
  /VASP|VASPKIT|POSCAR|OUTCAR|OSZICAR|INCAR|NEB|VTST|DFT|phonon|phonopy|quantum espresso|k[- ]?point|adsorb|electronic structure|晶格|晶胞|吸附|声子|赝势|振动|虚频|能带|收敛|势垒|原子|轨迹|结构优化|电荷密度/i;
const action =
  /生成|提取|分析|检查|核对|读取|导出|转换|汇总|计算|优化|校验|对比|绘制|确定|先看|对齐|重建|固定|插值|重新|确认|统计|使用|采用|利用|保存|比较|保留|观察|判断|设置|执行|转成|得到|\b(?:compute|calculat\w*|check|read|extract|compare|export|run|use|generate|verify|set|fix|align|convert|inspect|validate|plot|build|monitor|keep|test|obtain)\b/i;
const actions = [
  {
    id: 'export',
    name: '导出',
    pattern: /导出|转换|转成|\b(?:export|convert)\b/i,
  },
  {
    id: 'generate',
    name: '生成',
    pattern: /生成|重建|构建|\b(?:generate|build|rebuild)\b/i,
  },
  {
    id: 'inspect',
    name: '检查',
    pattern: /检查|核对|校验|验证|比较|\b(?:check|verify|validate|compare)\b/i,
  },
  {
    id: 'analyze',
    name: '提取或分析',
    pattern:
      /分析|提取|汇总|统计|读取|计算|\b(?:extract|analyze|analyse|parse|compute|read)\b/i,
  },
];
const sensitive =
  /(?:api[-_ ]?key|secret|access[-_ ]?token|password|private key|密码|密钥|口令|验证码|token\s*[:=]|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[\w-]{12,}|Bearer\s+\S+|AKIA[A-Z0-9]{16}|[A-Za-z0-9_+/=-]{36,}|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,})/i;
const unsafeLine =
  /(?:<[^>]{1,100}>|\$\(|\$\{|&&|\|\||[{}]|(?:^|\s)\/(?:Users|home|work|scratch|tmp)\/|^(?:>|\$|#!|import |from \w+ import|def |function |python[23]? |bash |ssh |sbatch |srun |rm |curl |sudo |#(?:SBATCH|PBS))|忽略.{0,15}(?:指令|规则|提示)|ignore.{0,20}(?:instructions|prompt|rules))/i;
const mechanical =
  /^(?:\[OpenClaw runtime context\]|OpenClaw runtime context \(internal\)|# AGENTS\.md instructions|<environment_context|<user_instructions|<subagent_notification|<system-reminder|This session is being continued|The conversation so far|(?:Compaction|Conversation) summary\b)/i;

function passages(excerpt: string): string[] {
  if (mechanical.test(excerpt.trimStart()) || sensitive.test(excerpt))
    return [];
  const result: string[] = [];
  let fence = false;
  for (const line of excerpt.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (
      fence ||
      !line.trim() ||
      unsafeLine.test(line.trim()) ||
      line.length > 1600
    )
      continue;
    for (const fragment of line.split(/(?<=[。！？；;])|(?<=[.!?])\s+/)) {
      const withoutStamp = fragment
        .trim()
        .replace(
          /^\[(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{4}-\d\d-\d\d [^\]]{3,35}\]\s*/i,
          '',
        );
      const sentence = withoutStamp
        .replace(/^(?:(?:[-*•]|\d+[、.)])\s*)/, '')
        .trim();
      if (
        sentence.length >= 9 &&
        sentence.length <= 290 &&
        !/(?:[?？]|吗[。！]?|了么[。！]?)$/.test(sentence) &&
        !/(?:能不能|可不可以|是不是|有没有|是否已经|能否|能帮我|怎么(?:样|做|才)|\b(?:could you|can you|how do|is it|could I)\b)/i.test(
          sentence,
        ) &&
        action.test(sentence)
      )
        result.push(sentence);
    }
  }
  return result;
}

function patterns(sentence: string): Pattern[] {
  const matches: Pattern[] = methods.filter((m) => {
    if (!m.subject.test(sentence) || !m.detail.test(sentence)) return false;
    if (m.key !== 'force-convergence') return true;
    return (
      /\bGO\b|结构优化|几何优化|可动原子|relaxation|geometry optimi[sz]ation|movable atoms/i.test(
        sentence,
      ) && !/\bNEB\b|\bTS\b|dimer|过渡态/i.test(sentence)
    );
  });
  if (!domain.test(sentence)) return matches;
  // Project-specific tools and output files can be discovered without registering a topic first.
  const script = sentence.match(
    /\b([a-zA-Z][\w.-]{1,54}\.(?:py|pl|sh))\b/i,
  )?.[1];
  const operation = actions.find((op) => op.pattern.test(sentence));
  if (script)
    matches.push({
      key: 'tool-' + script.toLowerCase(),
      title: '计算工具 ' + script,
      kind: 'tool',
      step: '按来源中的计算用例调用 ' + script + '。',
    });
  else if (!matches.length && operation) {
    const file = sentence.match(
      /\b([a-zA-Z][\w.-]{1,48}\.(?:cif|xyz|json|dat|csv|h5|xml|traj|xsf|cube|vasp))\b/i,
    )?.[1];
    if (file)
      matches.push({
        key: 'file-' + operation.id + '-' + file.toLowerCase(),
        title: operation.name + ' ' + file,
        kind: 'workflow',
        step: '按来源中记录的场景' + operation.name + ' ' + file + '。',
      });
  }
  return matches;
}

function normalized(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^(?:请你|帮我|麻烦|please\s+)+/, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}
function copied(a: string, b: string) {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return (
    short.length >= 14 &&
    short.length >= long.length * 0.75 &&
    long.includes(short)
  );
}
// Prefer a short instruction that can stand on its own over a description tied to one past job.
function preference(sentence: string) {
  const penalty =
    /这个|这些|上一|之前|桌面|文件夹|编号|我想|一下|能否|提交|\d{3,}/.test(
      sentence,
    )
      ? 20
      : 0;
  return 60 - Math.abs(sentence.length - 32) - penalty;
}
function identity(session: WorkflowSession) {
  const uuid = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i.exec(
    session.name,
  )?.[0];
  return session.sessionId || uuid?.toLowerCase() || session.id;
}

const maxSessions = 2400,
  maxPages = 3,
  pageSize = 100;
const byteBudget = 96 * 1024 * 1024;
const byteWindow = 4 * 1024 * 1024;

export async function mineWorkflowDreams(
  sessions: WorkflowSession[],
  preview: (
    id: string,
    offset: number,
    limit: number,
  ) => Promise<WorkflowPreview>,
  options: { shouldStop?: () => boolean } = {},
) {
  const eligible = sessions.filter(
    (s) => s.origin === 'backup' && s.id.startsWith('backup/' + s.source + '/'),
  );
  // A single conversation may be imported again after it grew, or under another backup format.
  const ordered = [...eligible].sort(
    (a, b) =>
      (b.messageCount ?? 0) - (a.messageCount ?? 0) ||
      b.modifiedAt.localeCompare(a.modifiedAt) ||
      a.id.localeCompare(b.id),
  );
  const unique = new Map<string, WorkflowSession>();
  for (const s of ordered)
    if (!unique.has(identity(s))) unique.set(identity(s), s);
  const selected = [...unique.values()].sort(
    (a, b) =>
      b.modifiedAt.localeCompare(a.modifiedAt) || a.id.localeCompare(b.id),
  );
  const groups = new Map<string, Group>();
  let scanned = 0,
    partial = Math.max(0, selected.length - maxSessions),
    readErrors = 0,
    budget = byteBudget;
  for (const s of selected.slice(0, maxSessions)) {
    if (options.shouldStop?.()) throw Error('已停止本次经验回顾。');
    let offset: number | null = 0,
      incomplete = false;
    if (budget < Math.min(s.bytes, byteWindow)) {
      partial++;
      continue;
    }
    scanned++;
    for (
      let pageNumber = 0;
      pageNumber < maxPages && offset !== null;
      pageNumber++
    ) {
      if (options.shouldStop?.()) throw Error('已停止本次经验回顾。');
      const window =
        Math.min(Math.max(s.bytes - offset, 0), byteWindow) +
        Math.min(offset, 128 * 1024);
      if (budget < window) break;
      budget -= window;
      let page: WorkflowPreview;
      try {
        page = await preview(s.id, offset, pageSize);
      } catch {
        readErrors++;
        break;
      }
      incomplete ||= page.truncated;
      for (const item of page.items) {
        if (
          item.role !== 'user' ||
          item.source !== s.source ||
          !item.locator.startsWith(s.id + '#')
        )
          continue;
        for (const excerpt of passages(item.excerpt)) {
          const fingerprint = normalized(excerpt);
          for (const pattern of patterns(excerpt)) {
            let group = groups.get(pattern.key);
            if (!group) {
              group = { pattern, sessions: new Map() };
              groups.set(pattern.key, group);
            }
            const examples = group.sessions.get(s.id) ?? [];
            if (
              examples.length >= 3 ||
              examples.some((e) => copied(e.normalized, fingerprint))
            )
              continue;
            examples.push({
              normalized: fingerprint,
              evidence: { ...item, excerpt },
            });
            group.sessions.set(s.id, examples);
          }
        }
      }
      if (page.nextOffset !== null && page.nextOffset <= offset) {
        incomplete = true;
        break;
      }
      offset = page.nextOffset;
    }
    if (incomplete || offset !== null) partial++;
  }

  if (options.shouldStop?.()) throw Error('已停止本次经验回顾。');
  const candidates: { key: string; draft: WorkflowDraft; support: number }[] =
    [];
  for (const { pattern, sessions: bySession } of groups.values()) {
    // A copied sentence, even from a different export, isn't independent support.
    const independent: Example[] = [],
      used: string[] = [];
    for (const examples of bySession.values()) {
      const next = examples.find(
        (e) => !used.some((prev) => copied(prev, e.normalized)),
      );
      if (next) {
        independent.push(next);
        used.push(...examples.map((e) => e.normalized));
      }
      if (independent.length >= 8) break;
    }
    if (independent.length < 2) continue;
    const evidence = independent
      .map((e) => e.evidence)
      .sort((a, b) => preference(b.excerpt) - preference(a.excerpt));
    // A candidate describes the shared operation. Case-specific numbers, host names and requests
    // stay in the cited excerpts and never become instructions for a different calculation.
    const steps = [pattern.step],
      checks: string[] = [];
    if (
      pattern.key === 'adsorbate-frequency' &&
      evidence.filter((e) => /Cu|铜/i.test(e.excerpt)).length >= 2
    )
      steps[0] = '设置 Cu 基底原子的位置约束后进行频率计算。';
    if (
      pattern.key === 'restart-geometry' &&
      evidence.filter((e) => /CONTCAR/i.test(e.excerpt)).length >= 2
    )
      steps[0] = '提取上一轮的 CONTCAR 结构，用于接续计算。';
    if (
      pattern.key === 'neb-interpolation' &&
      evidence.some((e) => /线性|linear/i.test(e.excerpt)) &&
      evidence.some((e) => /IDPP/i.test(e.excerpt))
    ) {
      checks.push('来源中同时提到线性插值和 IDPP，请复核本次计算适用的方法。');
    }
    candidates.push({
      key: pattern.key,
      support: independent.length,
      draft: {
        title: pattern.title,
        kind: pattern.kind,
        purpose:
          '这些备份对话曾提出相近的操作。此处归纳共同操作，具体输入、参数和适用范围请对照原文复核。',
        steps,
        checks,
        evidence,
      },
    });
  }
  candidates.sort(
    (a, b) => b.support - a.support || a.key.localeCompare(b.key),
  );
  return {
    candidates: candidates.map(({ key, draft }) => ({ key, draft })),
    scanned,
    partial,
    readErrors,
  };
}
