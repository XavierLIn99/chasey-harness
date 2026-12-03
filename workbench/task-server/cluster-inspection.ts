import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { calculationNames, type ClusterObservation } from '../src/tasks/clusters.js';
import { profiles, ruleKey, type TrackingProfile } from '../src/tasks/tracking.js';
import type { Workspace } from '../src/tasks/types.js';

interface ProbeTarget { jobId: string; submittedAt: string; directory: string }

function encodeRules(profiles: TrackingProfile[], assignments: Record<string,string | undefined>, target?: ProbeTarget) {
  const types:Record<string, Record<string, {file:string;format:string;selector:string;kind:string}>> = {};
  const keys:Record<string,Record<string,string>> = {};
  for (const p of profiles) {
    const fields = p.fields.filter((f): f is typeof f & {source:NonNullable<typeof f.source>} => !!f.source);
    if (!fields.length) continue;
    types[p.id] = Object.fromEntries(fields.map(f=>[f.id,{...f.source,kind:f.kind}]));
    keys[p.id] = Object.fromEntries(fields.map(f=>[f.id,ruleKey(f)]));
  }
  return {types, keys, assignments, target};
}

export function fileRules(workspace:Workspace, host:string) {
  const assigned = (workspace.jobMonitors ?? []).filter(j => j.host === host && j.typeId && j.submittedAt);
  const activeTypes = new Set([...Object.keys(calculationNames), ...assigned.map(j=>j.typeId)]);
  const assignments = Object.fromEntries(assigned.map(j=>[j.jobId+'@'+j.submittedAt,j.typeId]));
  return encodeRules(profiles(workspace).filter(t=>activeTypes.has(t.id)), assignments);
}

export function draftFileRules(profile: TrackingProfile, target: ProbeTarget) {
  return encodeRules([profile], { [target.jobId+'@'+target.submittedAt]:profile.id }, target);
}
type Rules = ReturnType<typeof fileRules>;
const analyzer = readFileSync(new URL('../scripts/cluster-job-details.py', import.meta.url), 'utf8');
// Older HPC Python installations may decode command-line text using an ASCII locale.
const asciiAnalyzer = analyzer.replace(/[^\x00-\x7f]/gu, ch => '\\U' + ch.codePointAt(0)!.toString(16).padStart(8, '0'));
const analyzerCommand = "python3 -I -c '" + asciiAnalyzer.replaceAll("'", "'\\''") + "'";

// Emit a bounded snapshot of this user's queue. Optional metrics cannot invalidate the queue.
const inspectionTemplate = String.raw`
export LC_ALL=C
set -o pipefail
query() {
  if command -v timeout >/dev/null; then timeout 6 "$@"; else "$@"; fi
}
scheduler=unknown
ready=no
vasp=none
login=$(id -un)
printf '\nCHASEY_CLUSTER_V2\n'
jobs() {
  awk -v family="$1" -v wanted=__CHASEY_WANTED__ '
    function record(id, state, name, account, dir, start, submitted) {
      if (id !~ /^[0-9]/ || id ~ /[[:cntrl:]]/ || state !~ /^[A-Za-z_+]+$/) return
      if (dir ~ /[[:cntrl:]]/ || length(dir)>4096) dir=""
      gsub(/[[:cntrl:]]/," ",name); gsub(/[[:cntrl:]]/," ",account)
      if (state=="RUNNING" || state=="COMPLETING") active[dir]++
      n++
      if ((wanted=="" || "j" id=="j" wanted) && stored<12) {
        stored++
        dirs[stored]=dir
        submits[stored]=submitted
        rows[stored]="JOB\t" id "\t" state "\t" substr(name,1,200) "\t" substr(account,1,120) "\t" dir "\t" start
      }
    }
    family=="slurm" {
      fields=split($0,c,"\037")
      if (fields==6 || fields==7) record(c[1],c[2],c[3],c[4],c[5],c[6],c[7])
      else if (NF==2) record($1,$2)
    }
    family=="pbs" && NF>=6 { record($1,$(NF-1),NF==6 ? $2 : $4) }
    family=="sge" && NF>=5 { record($1,$5,$3) }
    END {
      for (i=1;i<=stored;i++) print rows[i] "\t" (active[dirs[i]]>1 ? "shared" : "single") "\t" submits[i]
      printf "JOBS\t%d\n", n
    }
  '
}
if command -v sinfo >/dev/null || command -v squeue >/dev/null || command -v sbatch >/dev/null; then
  scheduler=Slurm
  if caps=$(query sinfo -h -o '%P|%a|%C' 2>/dev/null | awk -F'|' '
    $2=="up" && split($3,c,"/")==4 && c[2]~/^[0-9]+$/ && c[4]~/^[0-9]+$/ {
      p=$1; sub(/\*$/,"",p); total[p]+=c[4]; idle[p]+=c[2]
    }
    END { for (p in total) printf "CAP\t%s\tCPU\t%d\t%d\n",p,total[p],idle[p] }
  '); then
    if [ -n "$caps" ]; then ready=yes; printf '%s\n' "$caps"; fi
  fi
  format=$(printf '%%i\037%%T\037%%j\037%%a\037%%Z\037%%S\037%%V')
  if listing=$(SLURM_TIME_FORMAT=standard query squeue -h -u "$login" -o "$format" 2>/dev/null | jobs slurm); then
    printf '%s\n' "$listing"
    if command -v python3 >/dev/null; then
      printf '%s\n' "$listing" | query __CHASEY_ANALYZER__ 3<<'CHASEY_FILE_RULES' 2>/dev/null || true
__CHASEY_RULES__
CHASEY_FILE_RULES
    fi
  fi
elif command -v qstat >/dev/null; then
  scheduler=qstat
  if queues=$(query qstat -Qf 2>/dev/null); then
    scheduler=PBS
    if printf '%s\n' "$queues" | awk '
      /^Queue:/ { if (enabled && started) ok=1; enabled=started=0 }
      $1=="enabled" { enabled=tolower($3)=="true" }
      $1=="started" { started=tolower($3)=="true" }
      END { exit !(ok || (enabled && started)) }
    '; then ready=yes; fi
    if cap=$(query pbsnodes -a 2>/dev/null | awk '
      function node() {
        if (!name) return
        nodes++; if (n<0) incomplete=1; else total+=n
        if (state=="free" && n>=0) {
          if (assigned<0) idleUnknown=1; else if (assigned<=n) idle+=n-assigned
        }
        if (!state) idleUnknown=1
      }
      /^[^[:space:]]/ { node(); name=$1; n=assigned=-1; state="" }
      $1=="state" { state=$3 }
      $1=="np" && n<0 && $3~/^[0-9]+$/ { n=$3 }
      $1=="resources_available.ncpus" && $3~/^[0-9]+$/ { n=$3 }
      $1=="resources_assigned.ncpus" && $3~/^[0-9]+$/ { assigned=$3 }
      END { node(); if (nodes && !incomplete) printf "CAP\tPBS\tCPU\t%d\t%s\n",total,(idleUnknown?"?":idle+0) }
    '); then printf '%s\n' "$cap"; fi
    if listing=$(query qstat -u "$login" 2>/dev/null | jobs pbs); then printf '%s\n' "$listing"; fi
  elif caps=$(query qstat -g c 2>/dev/null | awk '
    /CLUSTER QUEUE/ && /AVAIL/ && /TOTAL/ { header=1; next }
    header && $5~/^[0-9]+$/ && $6~/^[0-9]+$/ { printf "CAP\t%s\tslots\t%d\t%d\n",$1,$6,$5 }
    END { if (!header) exit 1 }
  '); then
    scheduler=SGE
    if [ -n "$caps" ]; then ready=yes; printf '%s\n' "$caps"; fi
    if listing=$(query qstat -u "$login" 2>/dev/null | jobs sge); then printf '%s\n' "$listing"; fi
  elif raw=$(query qstat -u "$login" 2>/dev/null); then
    # Some sites allow personal job listings while withholding queue capacity.
    case "$raw" in
      *job-ID*prior*) scheduler=SGE; printf '%s\n' "$raw" | jobs sge ;;
      *Job*ID*Username*) scheduler=PBS; printf '%s\n' "$raw" | jobs pbs ;;
    esac
  fi
elif ! command -v qsub >/dev/null && ! command -v bjobs >/dev/null && ! command -v scontrol >/dev/null && ! command -v condor_q >/dev/null; then
  scheduler=direct
  cpu=$(nproc 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo '?')
  mem=$(awk '$1=="MemAvailable:" {print int($2/1024)}' /proc/meminfo 2>/dev/null)
  load=$(awk '{print $1}' /proc/loadavg 2>/dev/null)
  printf 'HOST\t%s\t%s\t%s\n' "$cpu" "$mem" "$load"
fi
if command -v vasp_std >/dev/null; then vasp=binary
elif type module >/dev/null 2>&1 && module -t avail vasp 2>&1 | grep -Ei '^[[:space:]]*vasp(/|[[:space:]]|$)' >/dev/null; then vasp=module
fi
printf 'RESULT\t%s\t%s\t%s\n' "$scheduler" "$ready" "$vasp"
`;
export function buildInspection(rules?:Rules) {
  const encoded = rules && (rules.target || Object.keys(rules.types).length)
    ? JSON.stringify({types:rules.types, assignments:rules.assignments, target:rules.target}) : '{}';
  const wanted = (rules?.target?.jobId ?? '').replaceAll("'", "'\\''");
  return inspectionTemplate.replace('__CHASEY_WANTED__', () => "'" + wanted + "'")
    .replace('__CHASEY_ANALYZER__', () => analyzerCommand).replace('__CHASEY_RULES__', () => encoded);
}
export const inspection = buildInspection();

const calculationSchema = z.object({
  software: z.literal('VASP'), basis: z.enum(['input', 'output']),
  type: z.enum(['go', 'static', 'md', 'neb', 'frequency']).optional(),
  step: z.number().int().nonnegative().optional(), energy: z.number().finite().optional(),
  maxForce: z.number().finite().nonnegative().optional(),
  temperature: z.number().finite().optional(), images: z.number().int().positive().optional(),
  mode: z.number().int().positive().optional(),
  ediffg: z.number().finite().optional(), nsw: z.number().int().nonnegative().optional(),
  convergence: z.enum(['reached', 'unconfirmed', 'limit']).optional(),
});

function quantity(value: string | undefined, fractional = false) {
  if (!value || !(fractional ? /^\d+(\.\d+)?$/ : /^\d+$/).test(value)) return null;
  const n = Number(value);
  return n <= Number.MAX_SAFE_INTEGER ? n : null;
}

export function parseInspection(stdout: string, rules?:Rules): Omit<ClusterObservation, 'checkedAt'> {
  const marker = 'CHASEY_CLUSTER_V2\n';
  const start = stdout.lastIndexOf(marker);
  if (start < 0) {
    const legacy = /^CHASEY_CLUSTER_V1 (Slurm|PBS|none) (binary|module|none)$/m.exec(stdout);
    if (!legacy) throw new Error('未读到完整的资源快照。');
    return { connected: true, scheduler: legacy[1] === 'none' ? null : legacy[1] as 'Slurm' | 'PBS',
      vasp: legacy[2] === 'none' ? null : legacy[2] as 'binary' | 'module' };
  }
  const lines = stdout.slice(start + marker.length).trimEnd().split('\n');
  const result = /^RESULT\t(Slurm|PBS|SGE|qstat|direct|unknown)\t(yes|no)\t(binary|module|none)$/.exec(lines.pop() ?? '');
  if (!result) throw new Error('未读到完整的资源快照。');
  const systems = { Slurm: 'Slurm', PBS: 'PBS', SGE: 'Grid Engine', qstat: 'qstat', direct: 'direct', unknown: null } as const;
  const observation: Omit<ClusterObservation, 'checkedAt'> = {
    connected: true, scheduler: systems[result[1] as keyof typeof systems], queueReady: result[2] === 'yes',
    vasp: result[3] === 'none' ? null : result[3] as 'binary' | 'module',
  };
  const sample: NonNullable<ClusterObservation['jobs']>['sample'] = [];
  for (const line of lines) {
    const [kind, a, b, c, d] = line.split('\t');
    if (kind === 'HOST') observation.host = { cpu: quantity(a), memoryMiB: quantity(b), load: quantity(c, true) };
    if (kind === 'JOB' && a && b && sample.length < 12) {
      const [, , , , , directory, , , submittedAt] = line.split('\t');
      sample.push({ id: a.slice(0, 100), state: b.slice(0, 40), ...(c && { name: c.slice(0, 200) }),
        ...(d && { account: d.slice(0, 120) }), ...(directory?.startsWith('/') && { directory: directory.slice(0, 4096) }),
        ...(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(submittedAt) && { submittedAt }) });
    }
    if (kind === 'CALC' && a && b) {
      const job = sample.find(item => item.id === a);
      try {
        const result = calculationSchema.safeParse(JSON.parse(b));
        if (job && result.success) job.calculation = result.data;
      } catch { /* A partial metric must not hide the queue. */ }
    }
    if (kind === 'DRAFT' && rules?.target && a === rules.target.jobId && (b === 'complete' || b === 'shared' || b === 'no-start')) {
      const target = rules.target;
      const job = sample.find(j => j.id === a && j.submittedAt === target.submittedAt && j.directory === target.directory);
      if (job) job.draftInspection = b;
    }
    if (kind === 'FILES' && rules && a && b) {
      const job = sample.find(item=>item.id===a);
      if (job) try {
        const data = JSON.parse(b);
        const profile = rules.assignments[job.id+'@'+job.submittedAt] ?? job.calculation?.type;
        if (profile && profile === data.profile && rules.types[profile]) {
          const readings:NonNullable<typeof job.files>['readings'] = {};
          for (const [id,rule] of Object.entries(rules.types[profile])) {
            const item = data.readings?.[id];
            if (!item) continue;
            const value = item.value;
            const key = rules.keys[profile][id];
            if ((rule.kind==='number' && Number.isFinite(value)) || (rule.kind==='text' && typeof value==='string' && value.length<=512))
              readings[id] = {rule:key,value};
            else if (typeof item.issue==='string' && item.issue.length<=80) readings[id] = {rule:key,issue:item.issue};
          }
          job.files = {profile, readings};
        }
      } catch { /* Queue data remains usable if a file record is incomplete. */ }
    }
    if (kind === 'JOBS' && quantity(a) !== null) observation.jobs = { total: Number(a), sample };
    const total = quantity(c);
    if (kind === 'CAP' && a && (b === 'CPU' || b === 'slots') && total !== null) {
      (observation.capacity ??= []).push({ name: a.slice(0, 120), unit: b, total, idle: quantity(d) });
    }
  }
  return observation;
}
