"""Read VASP summaries and user-selected output fields for sampled Slurm jobs."""
import datetime
import errno
import json
import math
import os
import re
import stat
import sys


NUMBER = r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[EeDd][+-]?\d+)?"


def read_part(directory, name, size, tail=False, since=None):
    try:
        fd = os.open(os.path.join(directory, name), os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or (since is not None and info.st_mtime < since):
                return ""
            if tail and info.st_size > size:
                stream.seek(-size, os.SEEK_END)
                stream.readline(size)
            return stream.read(size).decode("ascii", "replace")
    except OSError:
        return ""


def number(value):
    parsed = float(value.upper().replace("D", "E"))
    return parsed if math.isfinite(parsed) else None


def parameters(text):
    tags = {}
    for key, value in re.findall(r"(?:^|[;\s])\s*(IBRION|NSW|EDIFFG|IMAGES|SPRING|ICHAIN)\s*=\s*(" + NUMBER + r")\b", text, re.I):
        parsed = number(value)
        if parsed is not None:
            tags[key.upper()] = parsed
    return tags


def movable_mask(directory):
    lines = read_part(directory, "POSCAR", 524288).splitlines()
    try:
        i = 5
        if not lines[i].split()[0].isdigit():
            i += 1
        counts = [int(v) for v in lines[i].split("!")[0].split()]
        if not counts or min(counts) < 0 or not 0 < sum(counts) <= 10000:
            return None
        count = sum(counts)
        i += 1
        selective = lines[i].lstrip().lower().startswith("s")
        i += int(selective)
        if lines[i].strip()[:1].lower() not in ("d", "c", "k") or len(lines) < i + 1 + count:
            return None
        if not selective:
            return [True] * count
        mask = []
        for line in lines[i + 1:i + 1 + count]:
            flags = [v.upper() for v in line.split()[3:6]]
            # Axis-specific constraints are in lattice coordinates. Do not compare raw Cartesian forces.
            if flags not in (["T"] * 3, ["F"] * 3):
                return None
            mask.append(flags[0] == "T")
        return mask
    except (ValueError, IndexError):
        return None


def last_force(directory, tail):
    headers = list(re.finditer(r"(?im)^\s*POSITION\s+TOTAL-FORCE[^\n]*\n[ \t]*-+[ \t]*\n", tail))
    if not headers:
        return None
    mask = movable_mask(directory)
    if not mask or not any(mask):
        return None
    for header in reversed(headers):
        rows = tail[header.end():].split("\n", len(mask) + 2)
        if len(rows) <= len(mask) + 1 or not re.fullmatch(r"\s*-+\s*", rows[len(mask)]):
            continue
        maximum = 0.0
        for row, movable in zip(rows, mask):
            parts = row.split()
            if len(parts) != 6 or not all(re.fullmatch(NUMBER, v) for v in parts):
                break
            force = [number(v) for v in parts[3:]]
            if None in force:
                break
            if movable:
                maximum = max(maximum, math.hypot(math.hypot(force[0], force[1]), force[2]))
        else:
            return maximum if math.isfinite(maximum) else None
    return None


def calculate(directory, state, start, shared):
    if not os.path.isabs(directory) or shared:
        return None
    incar = read_part(directory, "INCAR", 32768)
    inputs = re.sub(r"[#!][^\n]*", "", incar)
    tags = parameters(inputs)
    head = ""
    run_time = None
    if state in ("RUNNING", "COMPLETING"):
        try:
            started = datetime.datetime.strptime(start, "%Y-%m-%dT%H:%M:%S").timestamp()
            head = read_part(directory, "OUTCAR", 65536, since=started)
            stamp = re.search(r"executed on[^\n]*?\bdate\s+(\d{4}\.\d\d\.\d\d)\s+(\d\d:\d\d:\d\d)", head, re.I)
            if stamp and re.search(r"\bvasp\.\d", head, re.I):
                opened = datetime.datetime.strptime(" ".join(stamp.groups()), "%Y.%m.%d %H:%M:%S").timestamp()
                if opened >= started:
                    run_time = opened
        except (ValueError, OverflowError, OSError):
            pass
    if run_time is None and not re.search(r"(?im)(?:^|;)\s*[A-Z][A-Z0-9_]*\s*=", inputs):
        return None
    if run_time is not None:
        tags.update(parameters(head))
    result = {"software": "VASP", "basis": "output" if run_time is not None else "input"}
    opt, steps, images = tags.get("IBRION"), tags.get("NSW"), tags.get("IMAGES", 0)
    # IMAGES can also describe non-NEB workflows. Require a band parameter.
    if images > 0:
        if tags.get("SPRING", 0) < 0 or tags.get("ICHAIN") == 0 or re.search(r"\bLCLIMB\s*=\s*\.?T", inputs, re.I):
            result.update(type="neb", images=int(images))
    elif opt in (5, 6, 7, 8):
        result["type"] = "frequency"
    elif opt in (1, 2, 3) and steps and steps > 0:
        result["type"] = "go"
        if "EDIFFG" in tags:
            result["ediffg"] = tags["EDIFFG"]
    elif opt == 0 and steps and steps > 0:
        result["type"] = "md"
    elif opt == -1 or steps == 0:
        result["type"] = "static"
    if result.get("type") in ("go", "md") and steps is not None:
        result["nsw"] = int(steps)
    if run_time is None:
        return result

    oszicar = read_part(directory, "OSZICAR", 32768, tail=True, since=run_time)
    # Ignore the last line if VASP is still writing it.
    for line in reversed(oszicar.split("\n")[:-1]):
        summary = re.match(r"^\s*(\d+)\s+(F|T)\s*=", line)
        if summary:
            result["step"] = int(summary.group(1))
            for label, key in [("E0", "energy"), ("T", "temperature")]:
                match = re.search(r"\b" + label + r"\s*=\s*(" + NUMBER + r")(?=\s|$)", line)
                if match and number(match.group(1)) is not None:
                    result[key] = number(match.group(1))
            break
    if result.get("type") in ("go", "frequency"):
        tail = read_part(directory, "OUTCAR", 262144, tail=True, since=run_time)
    if result.get("type") == "frequency":
        modes = re.findall(r"(?m)^\s*(\d+)\s+f(?:/i)?\s*=.*?\s(" + NUMBER + r")\s+cm-1", tail)
        if modes:
            result["mode"] = int(modes[-1][0])
    if result.get("type") == "go":
        max_force = last_force(directory, tail)
        if max_force is not None:
            result["maxForce"] = max_force
        if "reached required accuracy - stopping structural energy minimisation" in tail.lower():
            result["convergence"] = "reached"
        elif result.get("step", 0) >= steps:
            result["convergence"] = "limit"
        else:
            result["convergence"] = "unconfirmed"
    return result


def read_field_file(directory, path, fmt, started):
    parts = path.split("/")
    if any(not p or p.startswith(".") for p in parts):
        return None, "文件路径无效"
    fd = None
    try:
        fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
        for part in parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd)
            fd = child
        raw = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(raw, "rb") as stream:
            info = os.fstat(raw)
            if not stat.S_ISREG(info.st_mode):
                return None, "此路径没有指向普通输出文件"
            if info.st_mtime < started:
                return None, "文件上次修改早于本次作业的开始时间"
            limit = 65536
            if info.st_size > limit:
                if fmt == "json":
                    return None, "JSON 文件超过 64 KiB"
                stream.seek(-limit, os.SEEK_END)
                stream.readline(limit)
            content = stream.read(limit).decode("utf-8")
            return (json.loads(content) if fmt == "json" else content), None
    except FileNotFoundError:
        return None, "作业目录下未找到指定文件或子目录"
    except PermissionError:
        return None, "当前账号没有读取此文件的权限"
    except UnicodeDecodeError:
        return None, "请使用 UTF-8 文本输出"
    except (ValueError, RecursionError):
        return None, "JSON 格式暂不可读，请核对文件是否写完整"
    except OSError as error:
        if error.errno in (errno.ELOOP, errno.ENOTDIR):
            return None, "路径包含软链接，或中间路径不是目录"
        return None, "暂时无法读取指定文件"
    finally:
        if fd is not None:
            os.close(fd)


def extract_value(data, rule):
    selector = rule["selector"]
    if rule["format"] == "json":
        for key in selector.split("."):
            if isinstance(data, dict) and key in data:
                data = data[key]
            elif isinstance(data, list) and re.fullmatch(r"[0-9]+", key) and len(key) < 8 and int(key) < len(data):
                data = data[int(key)]
            else:
                return None
        value = data
    else:
        pattern = re.compile(r"(?<![\w.-])" + re.escape(selector) + r"\s*[:=]\s*")
        for line in reversed(data.split("\n")[:-1]):
            matches = list(pattern.finditer(line))
            if matches:
                value = line[matches[-1].end():].split(";", 1)[0].strip()
                if rule["kind"] == "number":
                    match = re.match(r"(" + NUMBER + r")(?=\s|,|$)", value)
                    parsed = number(match.group(1)) if match else None
                    if parsed is None:
                        raise ValueError("invalid number")
                    return parsed
                break
        else:
            return None
    if rule["kind"] == "number":
        if not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value):
            return value
    elif isinstance(value, str) and 0 < len(value.strip()) <= 512:
        return value.strip()
    raise ValueError("invalid field value")


def file_readings(fields, calc, config):
    assignment = fields[1] + "@" + (fields[8] if len(fields) > 8 else "")
    profile = config.get("assignments", {}).get(assignment, (calc or {}).get("type"))
    rules = config.get("types", {}).get(profile)
    if not rules or not os.path.isabs(fields[5]) or fields[7] != "single" or fields[2] not in ("RUNNING", "COMPLETING"):
        return
    try:
        started = datetime.datetime.strptime(fields[6], "%Y-%m-%dT%H:%M:%S").timestamp()
    except (ValueError, OverflowError, OSError):
        return
    readings, cache = {}, {}
    for key, rule in rules.items():
        path = rule["file"]
        if "%j" in path:
            if not re.fullmatch(r"[0-9][a-zA-Z0-9_.+,\[\]:-]{0,99}", fields[1]):
                readings[key] = {"issue": "作业号无法代入文件名"}
                continue
            path = path.replace("%j", fields[1])
        location = (path, rule["format"])
        if location not in cache:
            cache[location] = read_field_file(fields[5], *location, started)
        data, issue = cache[location]
        try:
            value = None if issue else extract_value(data, rule)
        except (ValueError, OverflowError):
            value = None
            issue = "字段要求有限数值，当前值类型或格式不匹配" if rule["kind"] == "number" else "字段要求长度不超过 512 的非空文本"
        if value is None and not issue:
            issue = "JSON 中未找到指定字段路径" if rule["format"] == "json" else "最近的完整日志行中未找到该字段"
        readings[key] = {"value": value} if value is not None else {"issue": issue}
    print("FILES", fields[1], json.dumps({"profile": profile, "readings": readings}, allow_nan=False), sep="\t", flush=True)


try:
    with os.fdopen(3, "r", encoding="utf-8") as rules_stream:
        config = json.load(rules_stream)
except (OSError, ValueError):
    config = {}

for line in sys.stdin:
    fields = line.rstrip("\n").split("\t")
    if len(fields) not in (8, 9) or fields[0] != "JOB":
        continue
    target = config.get("target")
    if target:
        if (len(fields) != 9 or fields[1] != target["jobId"] or fields[8] != target["submittedAt"]
                or fields[5] != target["directory"] or fields[2] not in ("RUNNING", "COMPLETING")):
            continue
        if fields[7] != "single":
            print("DRAFT", fields[1], "shared", sep="\t", flush=True)
            continue
        try:
            datetime.datetime.strptime(fields[6], "%Y-%m-%dT%H:%M:%S").timestamp()
        except (ValueError, OverflowError, OSError):
            print("DRAFT", fields[1], "no-start", sep="\t", flush=True)
            continue
    row = calculate(fields[5], fields[2], fields[6], fields[7] == "shared")
    if row:
        print("CALC", fields[1], json.dumps(row, allow_nan=False), sep="\t", flush=True)
    if config:
        file_readings(fields, row, config)
    if target:
        print("DRAFT", fields[1], "complete", sep="\t", flush=True)
