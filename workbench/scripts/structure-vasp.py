"""Bounded, read-only VASP geometry and normal-mode reader (Python standard library)."""
import datetime
import json
import math
import os
import pwd
import re
import stat
import subprocess
import sys

MAX_ATOMS = 4096
MAX_FRAMES = 12000
MIB = 1024 * 1024
FILES = ("POSCAR", "CONTCAR", "XDATCAR", "OUTCAR")
ELEMENTS = set(("H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn "
                "Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr "
                "Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr "
                "Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og").split())
NUM = r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[EDed][+-]?\d+)?"
MODE = re.compile(r"^\s*(\d+)\s+f\s*(/i)?\s*=.*?(" + NUM + r")\s+cm-1")
CONFIG = re.compile(r"^\s*(Direct|Cartesian)\s+configuration\s*=\s*(\d+)", re.I)


def scalar(text):
    x = float(text.replace("D", "E").replace("d", "e"))
    if not math.isfinite(x) or abs(x) > 1e12:
        raise ValueError("出现非有限或越界的数值")
    return x


def numbers(line, count):
    tokens = line.split()
    if len(tokens) < count:
        raise ValueError("坐标行不完整")
    return [scalar(t) for t in tokens[:count]]


def determinant(a):
    x, y, z = a
    return (x[0]*(y[1]*z[2]-y[2]*z[1]) + x[1]*(y[2]*z[0]-y[0]*z[2]) +
            x[2]*(y[0]*z[1]-y[1]*z[0]))


def header(lines, at, outcar_groups=None):
    scales = [scalar(v) for v in lines[at+1].split("!")[0].split()]
    lattice = [numbers(lines[i], 3) for i in range(at+2, at+5)]
    vol = abs(determinant(lattice))
    if vol < 1e-12:
        raise ValueError("晶胞体积为零")
    if len(scales) == 1 and scales[0]:
        s = scales[0] if scales[0] > 0 else (abs(scales[0]) / vol) ** (1/3)
        scales = [s] * 3
    elif len(scales) != 3 or min(scales) <= 0:
        raise ValueError("晶胞缩放参数无效")
    cell = [[v*s for v, s in zip(row, scales)] for row in lattice]
    i = at+5
    tokens = lines[i].split("!")[0].split()
    if tokens and all(t.isdigit() for t in tokens):
        counts = [int(v) for v in tokens]
        if outcar_groups is None or outcar_groups[1] != counts:
            raise ValueError("旧版结构缺少元素行；请同时选取元素分组与计数相符的 OUTCAR")
        elements = outcar_groups[0]
    else:
        elements = tokens
        if not elements or any(e not in ELEMENTS for e in elements):
            raise ValueError("元素行含有无法确认的元素符号")
        i += 1
        counts = [int(v) for v in lines[i].split("!")[0].split()]
    if len(counts) != len(elements) or min(counts) < 0 or not 0 < sum(counts) <= MAX_ATOMS:
        raise ValueError("元素数量不匹配或原子数超过 4096")
    symbols = [e for e, n in zip(elements, counts) for _ in range(n)]
    return cell, scales, symbols, i+1


def geometry(lines, first, cell, scales, symbols, direct, selective=False):
    xyz, flags = [], []
    for line in lines[first:first+len(symbols)]:
        q = numbers(line, 3)
        xyz.append([sum(q[i]*cell[i][j] for i in range(3)) for j in range(3)] if direct
                   else [v*s for v, s in zip(q, scales)])
        if selective:
            bits = [s.upper() for s in line.split()[3:6]]
            if len(bits) != 3 or any(s not in ("T", "F") for s in bits):
                raise ValueError("选择性约束标记不完整")
            flags.append([s == "T" for s in bits])
    if len(xyz) != len(symbols):
        raise ValueError("原子表尚未写完")
    result = dict(cell=cell, symbols=symbols, cartesian=xyz)
    if selective:
        result["selective"] = flags
    return result


class Dataset:
    def __init__(self, options):
        self.frame, self.mode = options.get("frame"), options.get("mode")
        self.groups = None
        self.frames, self.modes, self.warnings = [], {}, []
        self.geom = self.picked = self.vectors = self.mode_geom = None
        self.rank = -1

    def warn(self, msg):
        if msg not in self.warnings and len(self.warnings) < 30:
            self.warnings.append(msg)

    def add(self, key, label, geom, rank):
        self.frames.append(dict(id=key, label=label))
        if self.mode is None and ((self.frame and key == self.frame) or
                                  (self.frame is None and rank >= self.rank)):
            self.geom, self.picked, self.rank = geom, key, rank

    def poscar(self, text, name):
        lines = text.splitlines()
        cell, scales, symbols, i = header(lines, 0, self.groups)
        selective = lines[i].strip().lower().startswith("s")
        i += int(selective)
        axis = lines[i].strip().lower()[:1]
        if axis not in ("d", "c", "k"):
            raise ValueError("缺少 Direct 或 Cartesian 坐标标识")
        geom = geometry(lines, i+1, cell, scales, symbols, axis == "d", selective)
        self.add(name, name, geom, 4 if name == "CONTCAR" else 1)
        return geom

    def xdatcar(self, text):
        lines = text.splitlines()
        cell, scales, symbols, i = header(lines, 0, self.groups)
        sequence = 0
        while i < len(lines):
            if not lines[i].strip():
                i += 1
                continue
            if not CONFIG.match(lines[i]):
                cell, scales, symbols, i = header(lines, i, self.groups)
            match = CONFIG.match(lines[i])
            if not match:
                raise ValueError("该帧缺少 configuration 标记")
            sequence += 1
            if sequence > MAX_FRAMES:
                self.warn("XDATCAR 仅索引前 12000 个完整构型。")
                break
            geom = geometry(lines, i+1, cell, scales, symbols, match.group(1).lower() == "direct")
            self.add("XDATCAR:"+str(sequence), "XDATCAR · 构型 "+match.group(2), geom, 3)
            i += 1 + len(symbols)


def groups_from_outcar(text):
    counts_line = re.search(r"ions per type\s*=\s*([0-9 \t]+)", text, re.I)
    counts = [int(v) for v in counts_line.group(1).split()] if counts_line else []
    if counts and not 0 < sum(counts) <= MAX_ATOMS:
        raise ValueError("OUTCAR 原子数超过范围")
    elements = re.findall(r"VRHFIN\s*=\s*([A-Z][a-z]?)\s*:", text)
    if not elements:
        elements = re.findall(r"TITEL\s*=\s*\S+\s+([A-Z][a-z]?)(?:[_\s]|$)", text, re.M)
    return (elements[:len(counts)],counts)


def outcar_metadata(text, fallback):
    elements, counts = groups_from_outcar(text)
    symbols = None
    if counts and len(elements) >= len(counts) and all(e in ELEMENTS for e in elements[:len(counts)]):
        symbols = [e for e,n in zip(elements,counts) for _ in range(n)]
    nions = re.search(r"\bNIONS\s*=\s*(\d+)", text)
    if symbols and nions and int(nions.group(1)) != len(symbols):
        raise ValueError("OUTCAR 的 NIONS 与元素计数不一致")
    if not symbols and fallback:
        symbols = fallback["symbols"]
        counts_match = sum(counts) == len(symbols)
        start = 0
        for count in counts:
            if count and len(set(symbols[start:start+count])) != 1:
                counts_match = False
            start += count
        if (counts and not counts_match) or (nions and int(nions.group(1)) != len(symbols)):
            raise ValueError("OUTCAR 与结构文件的原子数量不一致")
    if not symbols:
        raise ValueError("无法确认振动原子的元素与顺序，请同时选取同一次计算的 POSCAR")
    masses = None
    if counts:
        # VASP outputs individual POTCAR masses and, on some versions, a later full list per type.
        mass_rows = [line.split(";")[0].split() for line in re.findall(r"^\s*POMASS\s*=\s*([^\n]+)", text, re.M)]
        per_type = None
        for toks in mass_rows:
            try:
                vals = [scalar(tok) for tok in toks]
                if len(vals) == len(counts):
                    per_type = vals
            except ValueError:
                pass
        if per_type is None and len(mass_rows) >= len(counts):
            per_type = [scalar(toks[0]) for toks in mass_rows[:len(counts)] if toks]
        if per_type and len(per_type) == len(counts) and min(per_type) > 0:
            masses = [m for m,n in zip(per_type,counts) for _ in range(n)]
    return symbols, masses


def lattice_at(lines, i):
    cell = [numbers(lines[k], 3) for k in range(i+1, i+4)]
    if abs(determinant(cell)) < 1e-12:
        raise ValueError("晶胞体积为零")
    return cell


def scan_outcar(dataset, head, tail, fallback, partial):
    symbols, masses = outcar_metadata(head, fallback)
    n = len(symbols)
    fixed = re.search(r"\bISIF\s*=\s*([012])\b",head)
    default_cell = None
    if fixed:
        head_lines = head.splitlines()
        for i,line in enumerate(head_lines):
            if "direct lattice vectors" in line.lower() and "reciprocal lattice vectors" in line.lower():
                default_cell = lattice_at(head_lines,i)
                break
        if default_cell is None and fallback and fallback["symbols"] == symbols:
            default_cell = fallback["cell"]
    lines = tail.splitlines()
    cell, section, ids, found = default_cell, None, 0, False
    i, last = 0, None
    while i < len(lines):
        line = lines[i]
        i += 1
        lower = line.lower()
        if "direct lattice vectors" in lower and "reciprocal lattice vectors" in lower:
            cell = lattice_at(lines,i-1)
            continue
        if re.match(r"^\s*POSITION\s+TOTAL-FORCE", line, re.I):
            if i >= len(lines) or not re.fullmatch(r"\s*-+\s*",lines[i]):
                continue
            first = i+1
            if first+n >= len(lines) or not re.fullmatch(r"\s*-+\s*",lines[first+n]):
                continue
            if cell is None:
                continue
            xyz = [numbers(row,6)[:3] for row in lines[first:first+n]]
            ids += 1
            geom = dict(cell=cell, symbols=symbols, cartesian=xyz)
            if partial:
                last = geom
            elif ids <= MAX_FRAMES:
                dataset.add("OUTCAR:"+str(ids),"OUTCAR · 力表 "+str(ids),geom,2)
            else:
                dataset.warn("OUTCAR 仅索引前 12000 张完整力表。")
            i = first+n+1
            continue
        if "eigenvectors" in lower and ("dynamical matrix" in lower or ("division" in lower and "mass" in lower)):
            section = "physical" if "division" in lower and "mass" in lower else "weighted"
            found = True
            continue
        match = MODE.match(line)
        if not match or not section:
            continue
        idx = int(match.group(1))
        if not 1 <= idx <= 3*n:
            continue
        if i >= len(lines) or lines[i].lower().split()[:6] != ["x","y","z","dx","dy","dz"]:
            continue
        first = i+1
        if first+n > len(lines):
            dataset.warn("OUTCAR 中尚未写完的振动模式已跳过。")
            continue
        try:
            rows = [numbers(row,6) for row in lines[first:first+n]]
            if any(len(row.split()) != 6 for row in lines[first:first+n]):
                continue
            # A longer atom table cannot be associated with a shorter supplied structure.
            if first+n < len(lines) and re.match(r"^\s*"+NUM+r"\s+"+NUM,lines[first+n]):
                continue
            freq = abs(scalar(match.group(3)))
        except ValueError:
            continue
        i = first+n
        if cell is None:
            dataset.warn("无法确定该振动模式对应的晶胞；请提供完整 OUTCAR。")
            continue
        if section == "weighted" and not masses:
            dataset.warn("质量加权模式缺少 POMASS；需要原始质量或 VASP 的除质量平方根模式表。")
            continue
        dataset.modes[idx] = dict(index=idx, frequencyCm=freq, imaginary=bool(match.group(2)))
        if idx == dataset.mode or (dataset.mode is None and idx == 1):
            vectors = [row[3:] for row in rows]
            if section == "weighted":
                vectors = [[v/math.sqrt(m) for v in row] for row,m in zip(vectors,masses)]
            dataset.mode_geom = dict(cell=cell,symbols=symbols,cartesian=[row[:3] for row in rows])
            dataset.vectors = vectors
    if partial and last:
        dataset.add("OUTCAR:last","OUTCAR · 末段最后完整力表",last,2)
    if partial and not found:
        dataset.warn("OUTCAR 末段未找到完整的振动模式章节。")


def live_start(directory, job):
    fmt = "\x1f".join(("%i","%T","%Z","%S","%V"))
    env = dict(os.environ, SLURM_TIME_FORMAT="standard", LC_ALL="C")
    proc = subprocess.run(["squeue","-h","-u",pwd.getpwuid(os.getuid()).pw_name,"-o",fmt],
                          stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,env=env,timeout=8,check=True)
    rows = [s.split("\x1f") for s in proc.stdout.decode("utf-8","replace").splitlines()]
    live = [r for r in rows if len(r)==5 and r[1] in ("RUNNING","COMPLETING")]
    matches = [r for r in live if r[0]==job["id"] and r[4]==job["submittedAt"] and r[2]==directory]
    if len(matches)!=1 or sum(os.path.realpath(r[2])==os.path.realpath(directory) for r in live) != 1:
        raise ValueError("当前作业身份、运行状态或目录独占性无法确认。结束的作业可从已收录的目录打开。")
    return datetime.datetime.strptime(matches[0][3],"%Y-%m-%dT%H:%M:%S").timestamp()


def load_files(options, dataset):
    if "files" in options:
        return {k:(v,v,False) for k,v in options["files"].items() if k in FILES and v.strip()}
    directory = options["directory"]
    since = live_start(directory,options["job"]) if "job" in options else None
    result = {}
    root = os.open(directory, os.O_RDONLY|os.O_DIRECTORY)
    try:
        for name in FILES:
            try:
                fd = os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=root)
            except FileNotFoundError:
                continue
            except OSError:
                dataset.warn(name+" 无法作为普通文件读取。")
                continue
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or (since is not None and name != "POSCAR" and info.st_mtime < since):
                os.close(fd)
                dataset.warn(name+" 不是普通文件或早于本次作业，已跳过。")
                continue
            with os.fdopen(fd,"rb") as stream:
                limit = (32 if name == "XDATCAR" else 16 if name == "OUTCAR" else 4)*MIB
                partial = info.st_size > limit
                if partial and name in ("POSCAR","CONTCAR"):
                    dataset.warn(name+" 超过 4 MiB，已跳过。")
                    continue
                head = stream.read((2*MIB if partial and name == "OUTCAR" else limit))
                tail = head
                if name == "OUTCAR" and partial:
                    stream.seek(-limit,os.SEEK_END)
                    stream.readline(limit)
                    tail = stream.read(limit)
                    dataset.warn("大型 OUTCAR 读取头部 2 MiB 与末尾 16 MiB；力表仅列出末段最后一帧。")
                if partial and name == "XDATCAR":
                    dataset.warn("大型 XDATCAR 仅读取开头 32 MiB 的完整帧。")
                    tail = tail.rsplit(b"\n",1)[0] + b"\n"
                if since is not None and name == "OUTCAR":
                    stamp = re.search(rb"executed on[^\n]*?\bdate\s+(\d{4}\.\d\d\.\d\d)\s+(\d\d:\d\d:\d\d)",head,re.I)
                    if not stamp or datetime.datetime.strptime(stamp.group(1).decode()+" "+stamp.group(2).decode(),"%Y.%m.%d %H:%M:%S").timestamp() < since:
                        dataset.warn("OUTCAR 的运行时间无法与该作业对应，已跳过。")
                        continue
                if since is not None and name != "POSCAR" and tail and not tail.endswith(b"\n"):
                    tail = tail[:tail.rfind(b"\n")+1]
                result[name] = (head.decode("utf-8","replace"),tail.decode("utf-8","replace"),partial)
    finally:
        os.close(root)
    return result


def read(options):
    ds = Dataset(options)
    files = load_files(options,ds)
    reference = None
    if "OUTCAR" in files:
        head, tail, partial = files["OUTCAR"]
        starts = re.compile(r"^\s*vasp\.\d", re.M | re.I)
        if (len(starts.findall(head)) > 1 or (partial and starts.search(tail))):
            del files["OUTCAR"]
            ds.warn("OUTCAR 含有拼接的多次运行，请选择单次运行的文件。")
        else:
            try:
                elements, counts = groups_from_outcar(head)
                if counts and len(counts)==len(elements) and all(e in ELEMENTS for e in elements):
                    ds.groups = (elements,counts)
            except ValueError:
                pass
    for name in FILES:
        if name not in files:
            continue
        head,tail,partial = files[name]
        try:
            if name in ("POSCAR","CONTCAR"):
                geom = ds.poscar(tail,name)
                if name == "POSCAR" or reference is None:
                    reference = geom
            elif name == "XDATCAR":
                ds.xdatcar(tail)
            else:
                scan_outcar(ds,head,tail,reference,partial)
        except (ValueError,IndexError) as error:
            ds.warn(name+" 解析未完成："+(str(error) if isinstance(error,ValueError) else "文件头或帧不完整"))
    out = dict(frames=ds.frames,modes=[ds.modes[k] for k in sorted(ds.modes)],warnings=ds.warnings,structure=ds.geom)
    if ds.mode is not None:
        if ds.mode_geom is None or ds.mode not in ds.modes:
            raise ValueError("未找到该编号的完整振动模式，请重新读取。")
        out.update(structure=ds.mode_geom,selectedMode=ds.mode,vectors=ds.vectors)
    elif ds.frame and ds.picked != ds.frame:
        raise ValueError("当前文件中没有所选的完整结构帧，请重新读取。")
    elif ds.geom:
        out["selectedFrame"] = ds.picked
    elif ds.mode_geom and 1 in ds.modes:
        out.update(structure=ds.mode_geom,selectedMode=1,vectors=ds.vectors)
    elif not ds.warnings:
        ds.warn("目录中没有可读取的 POSCAR、CONTCAR、XDATCAR 或 OUTCAR。")
    return out


if __name__ == "__main__":
    try:
        response = read(json.loads(sys.stdin.buffer.read(12*1024*1024+1).decode("utf-8")))
        print(json.dumps(response,ensure_ascii=True,allow_nan=False))
    except (ValueError,KeyError,IndexError,OSError,subprocess.SubprocessError) as exc:
        print(json.dumps({"error":str(exc)},ensure_ascii=True))
