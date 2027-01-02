#!/usr/bin/env python3
"""OPL Status Universal Zero-Dependency Shared & Private Space Telemetry Probe (v1.3).

Compatible with Python 3.6+ (including CentOS 7, Ubuntu 20.04/24.04, Alibaba Cloud Linux 3,
WSL2, Proxmox VE, macOS, and NAS appliances) using only the Python standard library:
  1. Host CPU cores, load, RAM, and structured storage volumes (with shared NFS/SMB/Ceph dedup keys)
  2. Heterogeneous AI accelerators: NVIDIA CUDA (nvidia-smi), T-Head/Alibaba PPU (ppu-smi),
     Huawei Ascend NPU (npu-smi), Hygon DCU / AMD ROCm (hy-smi / rocm-smi), Apple Silicon GPU
  3. Per-User Compute & Zero-du Petabyte-Safe Storage Attribution: maps active processes and AI PIDs
     to user accounts, reads O(1) Ceph/ICFS dir.rbytes xattrs & ZFS dataset stats instantaneously,
     and strictly avoids running du on network or multi-ten-TiB storage pools.
"""

import concurrent.futures
import datetime as dt
import json
import os
import platform
import pwd
import re
import shutil
import socket
import ssl
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT_FS = Path(os.sep)
NETWORK_FSTYPES = {"nfs", "nfs4", "cifs", "smb", "smbfs", "ceph", "icfs", "lustre", "beegfs", "glusterfs"}
LOCAL_DATA_FSTYPES = {"ext4", "xfs", "zfs", "btrfs", "apfs", "f2fs"}
IGNORED_SYSTEM_USERS = {
    "nobody",
    "daemon",
    "bin",
    "sys",
    "sync",
    "man",
    "lp",
    "mail",
    "news",
    "uucp",
    "proxy",
    "www-data",
    "backup",
    "list",
    "irc",
    "gnats",
    "systemd-network",
    "systemd-resolve",
    "systemd-timesync",
    "messagebus",
    "syslog",
    "sshd",
    "chrony",
    "dbus",
    "polkitd",
    "postfix",
    "ntp",
    "avahi",
    "gdm",
    "rtkit",
    "colord",
    "zabbix",
    "prometheus",
    "node_exporter",
    "clamav",
    "minio",
    "beegfs",
    "comp_icfs",
    "icfsadmin",
    "qaxsafe",
    "wsssr",
}


def env_str(key, default=""):
    return os.environ.get(key, default).strip()


def safe_unlink(path_obj):
    try:
        path_obj.unlink()
    except OSError:
        pass


def run_text_cmd(cmd, timeout=3.0, stdin_text=None):
    """Python 3.6+ compatible subprocess text runner."""
    proc = subprocess.run(
        cmd,
        input=stdin_text,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        universal_newlines=True,
        timeout=timeout,
        check=False,
    )
    return proc.returncode, proc.stdout or "", proc.stderr or ""


def check_output_text(cmd, timeout=3.0):
    return subprocess.check_output(
        cmd,
        universal_newlines=True,
        stderr=subprocess.DEVNULL,
        timeout=timeout,
    )


def load_env_file(path_str):
    path = Path(path_str).expanduser()
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip()
        if len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
            v = v[1:-1]
        if k and k not in os.environ:
            os.environ[k] = v


def slugify(text):
    s = re.sub(r"[^a-zA-Z0-9_-]+", "-", text.strip().lower()).strip("-")
    return s or ("node-%d" % (abs(hash(text)) % 10000))


def detect_primary_lan_ip():
    override_ip = env_str("COLLECTOR_IP")
    if override_ip:
        return override_ip
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.settimeout(1.0)
            s.connect(("1.1.1.1", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
    except OSError:
        pass
    try:
        ip = socket.gethostbyname(socket.gethostname())
        if ip and not ip.startswith("127."):
            return ip
    except OSError:
        pass
    return "127.0.0.1"


def _read_linux_default_gateway():
    route_file = ROOT_FS / "proc" / "net" / "route"
    if not route_file.is_file():
        return None
    try:
        lines = route_file.read_text(encoding="utf-8", errors="replace").splitlines()
        for ln in lines[1:]:
            parts = ln.split()
            if len(parts) < 4:
                continue
            dest, gw_hex, flags_hex = parts[1], parts[2], parts[3]
            if dest != "00000000":
                continue
            flags = int(flags_hex, 16)
            gw_val = int(gw_hex, 16)
            if (flags & 0x2) and gw_val != 0:
                return socket.inet_ntoa(struct.pack("=I", gw_val))
    except Exception:
        pass
    return None


def detect_default_gateway():
    sys_name = platform.system().lower()
    try:
        if sys_name == "linux":
            gw = _read_linux_default_gateway()
            if gw:
                return gw
            out = check_output_text(["ip", "route", "show", "default"], timeout=2.0)
            m = re.search(r"\bvia\s+(\d+\.\d+\.\d+\.\d+)\b", out)
            if m:
                return m.group(1)
        elif sys_name == "darwin":
            out = check_output_text(["route", "-n", "get", "default"], timeout=2.0)
            m = re.search(r"gateway:\s+(\d+\.\d+\.\d+\.\d+)", out)
            if m:
                return m.group(1)
    except Exception:
        pass
    return None


def tcp_rtt_ms(host, port, timeout=2.0):
    t0 = time.perf_counter()
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return round((time.perf_counter() - t0) * 1000.0, 1)
    except OSError:
        return None


def ping_or_tcp_ms(host, ports=(443, 80, 22, 53)):
    for p in ports:
        rtt = tcp_rtt_ms(host, p, timeout=1.2)
        if rtt is not None:
            return rtt
    sys_name = platform.system().lower()
    cmd = (
        ["ping", "-c", "1", "-W", "1000", host]
        if sys_name == "darwin"
        else ["ping", "-c", "1", "-W", "1", host]
    )
    try:
        out = check_output_text(cmd, timeout=2.5)
        m = re.search(r"time[=<]([\d.]+)\s*ms", out)
        if m:
            return round(float(m.group(1)), 1)
    except Exception:
        pass
    return None


def http_probe(url, timeout=3.5):
    t0 = time.perf_counter()
    ctx = ssl.create_default_context()
    if env_str("PROBE_INSECURE_TLS") in ("1", "true", "yes"):
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
    req = urllib.request.Request(url, headers={"User-Agent": "opl-status-private-probe/1.3"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            ms = round((time.perf_counter() - t0) * 1000.0, 1)
            ok = 200 <= resp.status < 400
            return ok, ms, ("HTTP %d" % resp.status)
    except urllib.error.HTTPError as e:
        ms = round((time.perf_counter() - t0) * 1000.0, 1)
        ok = e.code in (401, 403)
        return ok, ms, ("HTTP %d" % e.code)
    except Exception as e:
        return False, None, str(e)[:60]


def parse_opt_float(val):
    cleaned = str(val).strip()
    if not cleaned or cleaned.lower() in ("n/a", "[not supported]", "none", "null", "-"):
        return None
    try:
        return round(float(cleaned), 1)
    except ValueError:
        return None


def get_ignored_users():
    extra = {u.strip() for u in env_str("PROBE_IGNORE_USERS").split(",") if u.strip()}
    return IGNORED_SYSTEM_USERS | extra


def _load_passwd_maps():
    sys_name = platform.system().lower()
    min_uid = 501 if sys_name == "darwin" else 1000
    ignored = get_ignored_users()
    humans = set()
    homes = {}
    uid_to_user = {}
    try:
        for entry in pwd.getpwall():
            uname = entry.pw_name.strip()
            if uname:
                uid_to_user[entry.pw_uid] = uname
            if not uname or uname.startswith("_") or uname in ignored:
                continue
            if min_uid <= entry.pw_uid < 65000:
                humans.add(uname)
                if entry.pw_dir:
                    homes[uname] = Path(entry.pw_dir)
    except Exception:
        pass
    cur_user = os.environ.get("USER") or os.environ.get("LOGNAME") or ""
    if cur_user and cur_user not in ignored and not cur_user.startswith("_"):
        humans.add(cur_user)
        homes.setdefault(cur_user, Path.home())
    return humans, homes, uid_to_user


def build_human_users_map():
    humans, homes, _ = _load_passwd_maps()
    return humans, homes


def lookup_pid_owner(pid, pid_to_user):
    if pid in pid_to_user:
        return pid_to_user[pid]
    if platform.system().lower() == "linux":
        try:
            st = (ROOT_FS / "proc" / str(pid)).stat()
            return pwd.getpwuid(st.st_uid).pw_name
        except Exception:
            pass
    return "unknown"


def _resolve_cgroup_cache_path():
    custom = env_str("PROBE_CGROUP_STATE_FILE")
    if custom:
        return Path(custom).expanduser()
    uid_num = getattr(os, "geteuid", lambda: 0)()
    base_dir = Path("/run") if uid_num == 0 and os.access("/run", os.W_OK) else Path("/tmp")
    return base_dir / ("opl-private-probe-cgroup-%s.json" % uid_num)


def _atomic_write_json(target_path, data_obj):
    parent = target_path.parent
    parent.mkdir(parents=True, exist_ok=True)
    tmp_path = parent / (".%s.tmp.%s" % (target_path.name, os.getpid()))
    payload_bytes = json.dumps(data_obj, ensure_ascii=False).encode("utf-8")
    fd = os.open(str(tmp_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, payload_bytes)
        os.fsync(fd)
    finally:
        os.close(fd)
    os.replace(str(tmp_path), str(target_path))


def _read_linux_proc_stat_totals():
    stat_file = ROOT_FS / "proc" / "stat"
    if not stat_file.is_file():
        return None
    try:
        first = stat_file.read_text(encoding="utf-8").splitlines()[0]
        parts = first.split()
        if not parts or parts[0] != "cpu":
            return None
        nums = [int(x) for x in parts[1:]]
        total = sum(nums)
        idle = nums[3] + (nums[4] if len(nums) > 4 else 0)
        return total, idle
    except Exception:
        return None


def collect_linux_cgroup_v2_user_stats(human_users, uid_to_user):
    """Prefer Linux cgroup v2 cpu.stat (usage_usec delta) & memory.current per user/Slurm UID slice."""
    cg_root = ROOT_FS / "sys" / "fs" / "cgroup"
    if not (cg_root / "cgroup.controllers").is_file():
        return None

    ignored = get_ignored_users()
    include_sys = env_str("PROBE_INCLUDE_SYSTEM_USERS") in ("1", "true", "yes")
    uid_dirs = {}

    user_slice = cg_root / "user.slice"
    if user_slice.is_dir():
        for child in user_slice.iterdir():
            m = re.match(r"^user-(\d+)\.slice$", child.name)
            if m and child.is_dir():
                uid_dirs.setdefault(int(m.group(1)), []).append(child)

    for slurm_parent in (cg_root / "slurm", cg_root / "system.slice"):
        if not slurm_parent.is_dir():
            continue
        for uid_dir in slurm_parent.glob("**/uid_*"):
            m = re.match(r"^uid_(\d+)$", uid_dir.name)
            if m and uid_dir.is_dir():
                uid_dirs.setdefault(int(m.group(1)), []).append(uid_dir)

    if not uid_dirs:
        return None

    now_mono = time.time()
    raw_usage_usec = {}
    raw_mem_bytes = {}
    raw_pids_cur = {}

    for uid_num, dirs in uid_dirs.items():
        usec_sum = 0
        mem_sum = 0
        pids_sum = 0
        got_any = False
        for d in dirs:
            cpu_stat = d / "cpu.stat"
            if cpu_stat.is_file():
                try:
                    for ln in cpu_stat.read_text(encoding="utf-8").splitlines():
                        if ln.startswith("usage_usec "):
                            usec_sum += max(0, int(ln.split()[1]))
                            got_any = True
                            break
                except Exception:
                    pass
            mem_cur = d / "memory.current"
            if mem_cur.is_file():
                try:
                    mem_sum += max(0, int(mem_cur.read_text(encoding="utf-8").strip()))
                    got_any = True
                except Exception:
                    pass
            pids_cur = d / "pids.current"
            if pids_cur.is_file():
                try:
                    pids_sum += max(0, int(pids_cur.read_text(encoding="utf-8").strip()))
                except Exception:
                    pass
        if got_any:
            raw_usage_usec[str(uid_num)] = usec_sum
            raw_mem_bytes[uid_num] = mem_sum
            raw_pids_cur[uid_num] = pids_sum

    if not raw_usage_usec and not raw_mem_bytes:
        return None

    cache_path = _resolve_cgroup_cache_path()
    prev_ts = None
    prev_usec = {}
    if cache_path.is_file():
        try:
            cached = json.loads(cache_path.read_text(encoding="utf-8"))
            prev_ts = float(cached.get("ts") or 0.0)
            prev_usec = cached.get("usageUsec") or {}
        except Exception:
            prev_ts = None

    # If no recent tick state exists, take a brief 80ms local sample for instantaneous CPU rate
    dt_sec = (now_mono - prev_ts) if (prev_ts and 0.05 <= (now_mono - prev_ts) <= 900.0) else 0.0
    if dt_sec <= 0.0:
        prev_usec = dict(raw_usage_usec)
        time.sleep(0.08)
        now_mono = time.time()
        dt_sec = max(0.05, now_mono - (now_mono - 0.08))
        for uid_num, dirs in uid_dirs.items():
            usec_sum = 0
            for d in dirs:
                cpu_stat = d / "cpu.stat"
                if cpu_stat.is_file():
                    try:
                        for ln in cpu_stat.read_text(encoding="utf-8").splitlines():
                            if ln.startswith("usage_usec "):
                                usec_sum += max(0, int(ln.split()[1]))
                                break
                    except Exception:
                        pass
            raw_usage_usec[str(uid_num)] = usec_sum

    try:
        _atomic_write_json(cache_path, {"ts": now_mono, "usageUsec": raw_usage_usec})
    except Exception:
        pass

    out_stats = {}
    for uid_num in set(int(k) for k in raw_usage_usec.keys()) | set(raw_mem_bytes.keys()):
        uname = uid_to_user.get(uid_num)
        if not uname and pwd is not None:
            try:
                uname = pwd.getpwuid(uid_num).pw_name
            except Exception:
                uname = None
        if not uname:
            if uid_num < 1000 and not include_sys:
                continue
            uname = "uid_%d" % uid_num
        if uname in ignored and not include_sys:
            continue
        is_human = (
            uname in human_users
            or uid_num >= 1000
            or include_sys
        )
        delta_usec = max(0, raw_usage_usec.get(str(uid_num), 0) - int(prev_usec.get(str(uid_num), 0)))
        cpu_pct = (delta_usec / (dt_sec * 1_000_000.0)) * 100.0 if dt_sec > 0 else 0.0
        rss_kib = int(round(raw_mem_bytes.get(uid_num, 0) / 1024.0))
        if not is_human and not (uname == "root" and cpu_pct >= 50.0):
            continue
        out_stats[uname] = {
            "cpuPct": round(cpu_pct, 2),
            "rssKib": rss_kib,
            "procCount": max(0, int(raw_pids_cur.get(uid_num, 0))),
            "topCpu": round(cpu_pct, 2),
            "topCommand": "",
            "source": "cgroup_v2",
        }
    return out_stats


def _read_linux_proc_entries(uid_to_user):
    """Read Linux process stats directly from /proc without spawning ps."""
    proc_root = ROOT_FS / "proc"
    if not proc_root.is_dir():
        return None
    try:
        uptime_sec = float((proc_root / "uptime").read_text(encoding="utf-8").split()[0])
    except Exception:
        return None
    try:
        clk_tck = float(os.sysconf("SC_CLK_TCK"))
        page_kib = max(1, int(os.sysconf("SC_PAGE_SIZE")) // 1024)
    except Exception:
        return None
    if clk_tck <= 0:
        return None

    rows = []
    try:
        with os.scandir(str(proc_root)) as it:
            for entry in it:
                name = entry.name
                if not name.isdigit():
                    continue
                try:
                    pid = int(name)
                    st = entry.stat()
                    stat_raw = (proc_root / name / "stat").read_text(encoding="utf-8", errors="replace")
                    lparen = stat_raw.find("(")
                    rparen = stat_raw.rfind(")")
                    if lparen == -1 or rparen <= lparen:
                        continue
                    comm = stat_raw[lparen + 1 : rparen]
                    fields = stat_raw[rparen + 2 :].split()
                    if len(fields) <= 21:
                        continue
                    utime = int(fields[11])
                    stime = int(fields[12])
                    starttime = int(fields[19])
                    rss_pages = max(0, int(fields[21]))
                    elapsed = max(0.01, uptime_sec - (starttime / clk_tck))
                    pcpu = max(0.0, ((utime + stime) / clk_tck) / elapsed * 100.0)
                    rss_kib = rss_pages * page_kib
                    uname = uid_to_user.get(st.st_uid)
                    if not uname:
                        try:
                            uname = pwd.getpwuid(st.st_uid).pw_name
                            uid_to_user[st.st_uid] = uname
                        except Exception:
                            uname = str(st.st_uid)
                    rows.append((uname, pid, pcpu, rss_kib, comm))
                except OSError:
                    continue
                except (ValueError, IndexError):
                    continue
    except OSError:
        return None
    return rows or None


def collect_process_table(human_users, uid_to_user=None):
    sys_name = platform.system().lower()
    pid_to_user = {}
    user_stats = {}
    ignored = get_ignored_users()
    include_sys = env_str("PROBE_INCLUDE_SYSTEM_USERS") in ("1", "true", "yes")

    if uid_to_user is None and sys_name == "linux":
        _, _, uid_to_user = _load_passwd_maps()
    uid_map = uid_to_user if isinstance(uid_to_user, dict) else {}

    parsed_rows = None
    if sys_name == "linux":
        parsed_rows = _read_linux_proc_entries(uid_map)

    if parsed_rows is None:
        ps_cmd = (
            ["ps", "-axo", "user:32,pid,pcpu,rss,comm"]
            if sys_name == "linux"
            else ["ps", "-axo", "user,pid,pcpu,rss,comm"]
        )
        try:
            out = check_output_text(ps_cmd, timeout=3.5)
        except Exception:
            return pid_to_user, user_stats
        parsed_rows = []
        for idx, raw_ln in enumerate(out.splitlines()):
            if idx == 0:
                continue
            parts = raw_ln.strip().split(None, 4)
            if len(parts) < 5:
                continue
            uname, pid_s, pcpu_s, rss_s, comm_raw = parts
            try:
                parsed_rows.append((uname, int(pid_s), max(0.0, float(pcpu_s)), max(0, int(rss_s)), comm_raw))
            except ValueError:
                continue

    for uname, pid, pcpu, rss_kib, comm_raw in parsed_rows:
        pid_to_user[pid] = uname
        if uname in ignored and not include_sys:
            continue
        is_human = (
            uname in human_users
            or include_sys
            or (not human_users and uname != "root" and not uname.startswith("_") and uname not in ignored)
        )
        if not is_human and not (uname == "root" and pcpu >= 50.0):
            continue

        rec = user_stats.setdefault(
            uname,
            {
                "cpuPct": 0.0,
                "rssKib": 0,
                "procCount": 0,
                "topCpu": -1.0,
                "topCommand": "",
            },
        )
        rec["cpuPct"] += pcpu
        rec["rssKib"] += rss_kib
        if pcpu >= 0.5 or rss_kib >= 65536:
            rec["procCount"] += 1
        cmd_base = Path(comm_raw.strip()).name[:32]
        if pcpu > rec["topCpu"] and cmd_base not in ("ps", "sh", "bash", "zsh", "systemd", "launchd"):
            rec["topCpu"] = pcpu
            rec["topCommand"] = cmd_base

    if sys_name == "linux":
        cg_stats = collect_linux_cgroup_v2_user_stats(human_users, uid_map)
        if isinstance(cg_stats, dict) and cg_stats:
            for uname, cg_rec in cg_stats.items():
                ps_rec = user_stats.get(uname, {})
                cg_rec["topCommand"] = ps_rec.get("topCommand") or cg_rec.get("topCommand") or ""
                if cg_rec["procCount"] <= 0:
                    cg_rec["procCount"] = int(ps_rec.get("procCount", 0))
                user_stats[uname] = cg_rec
    return pid_to_user, user_stats


def find_smi_binary(names):
    for name in names:
        found = shutil.which(name)
        if found:
            return found
    wsl_smi = ROOT_FS / "usr" / "lib" / "wsl" / "lib" / "nvidia-smi"
    if "nvidia-smi" in names and wsl_smi.is_file():
        return str(wsl_smi)
    return None


def _resolve_hw_cache_path():
    uid_num = getattr(os, "geteuid", lambda: 0)()
    return Path(tempfile.gettempdir()) / ("opl-private-probe-hw-%s.json" % uid_num)


def _read_darwin_sysctl_batch(keys):
    result = {}
    if not keys:
        return result
    try:
        out = check_output_text(["sysctl", "-i"] + list(keys), timeout=2.0)
        for ln in out.splitlines():
            if ":" in ln:
                k, v = ln.split(":", 1)
                result[k.strip()] = v.strip()
    except Exception:
        pass
    return result


def read_ai_accelerators(mem_total_mib, mem_avail_mib, pid_to_user, cpu_brand=None, boot_sec=None):
    user_ai = {}
    if env_str("PROBE_DISABLE_GPU") in ("1", "true", "yes"):
        return [], user_ai

    smi_bin = find_smi_binary(("nvidia-smi", "ppu-smi"))
    if smi_bin:
        vendor = "ppu" if Path(smi_bin).name.startswith("ppu") else "nvidia"
        try:
            gpu_out = check_output_text(
                [
                    smi_bin,
                    "--query-gpu=index,uuid,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw",
                    "--format=csv,noheader,nounits",
                ],
                timeout=3.0,
            )
            uuid_to_idx = {}
            gpus = []
            for idx_fb, raw_ln in enumerate(gpu_out.splitlines()):
                if not raw_ln.strip():
                    continue
                parts = [p.strip() for p in raw_ln.split(",")]
                if len(parts) < 6:
                    continue
                try:
                    gpu_idx = int(parts[0])
                except ValueError:
                    gpu_idx = idx_fb
                gpu_uuid = parts[1]
                uuid_to_idx[gpu_uuid] = gpu_idx
                gpu_name = re.sub(r"^NVIDIA\s+GeForce\s+", "", parts[2]).strip() or parts[2]
                gpu_name = re.sub(r"^NVIDIA\s+", "", gpu_name).strip() or gpu_name
                gpus.append(
                    {
                        "index": gpu_idx,
                        "_uuid": gpu_uuid,
                        "name": gpu_name[:48],
                        "vendor": vendor,
                        "utilPct": parse_opt_float(parts[3]),
                        "vramUsedMib": parse_opt_float(parts[4]),
                        "vramTotalMib": parse_opt_float(parts[5]),
                        "tempC": parse_opt_float(parts[6]) if len(parts) > 6 else None,
                        "powerW": parse_opt_float(parts[7]) if len(parts) > 7 else None,
                        "activeProcs": 0,
                        "owners": [],
                    }
                )

            per_gpu_user_mib = {}
            per_gpu_procs = {}
            if gpus:
                try:
                    proc_out = check_output_text(
                        [
                            smi_bin,
                            "--query-compute-apps=gpu_uuid,pid,used_gpu_memory",
                            "--format=csv,noheader,nounits",
                        ],
                        timeout=2.5,
                    )
                    for raw_ln in proc_out.splitlines():
                        parts = [p.strip() for p in raw_ln.split(",")]
                        if len(parts) < 2 or not parts[0] or not parts[1].isdigit():
                            continue
                        g_uuid = parts[0]
                        pid = int(parts[1])
                        used_mib = parse_opt_float(parts[2]) if len(parts) > 2 else 0.0
                        used_val = used_mib if used_mib is not None else 0.0
                        g_idx = uuid_to_idx.get(g_uuid, 0)
                        per_gpu_procs[g_idx] = per_gpu_procs.get(g_idx, 0) + 1
                        uname = lookup_pid_owner(pid, pid_to_user)
                        per_gpu_user_mib.setdefault(g_idx, {})[uname] = (
                            per_gpu_user_mib.get(g_idx, {}).get(uname, 0.0) + used_val
                        )
                        ua = user_ai.setdefault(uname, {"cards": set(), "vramMib": 0.0, "procs": 0})
                        ua["cards"].add(g_idx)
                        ua["vramMib"] += used_val
                        ua["procs"] += 1
                except Exception:
                    pass

            is_service_node = env_str("PROBE_NODE_MODE").strip().lower() == "inference_service"
            attr_source = "cgroup_v2" if (ROOT_FS / "sys" / "fs" / "cgroup" / "cgroup.controllers").is_file() else "procfs"
            for g in gpus:
                g_idx = g["index"]
                g.pop("_uuid", None)
                g["activeProcs"] = per_gpu_procs.get(g_idx, 0)
                util_v = float(g.get("utilPct") or 0.0)
                vu_v = float(g.get("vramUsedMib") or 0.0)
                vt_v = float(g.get("vramTotalMib") or 0.0)
                vpct_v = (vu_v / vt_v * 100.0) if vt_v > 0 else 0.0
                if is_service_node:
                    g["state"] = "service"
                elif util_v <= 5.0 and (vpct_v >= 15.0 or vu_v >= 2048.0):
                    g["state"] = "hold"
                elif util_v < 15.0 and vpct_v < 15.0:
                    g["state"] = "free"
                else:
                    g["state"] = "active"
                owners_map = per_gpu_user_mib.get(g_idx, {})
                if owners_map:
                    sorted_owners = sorted(owners_map.items(), key=lambda kv: kv[1], reverse=True)
                    g["owners"] = [
                        ("%s (%.1fG)" % (u, m / 1024.0)) if m >= 100 else u
                        for u, m in sorted_owners[:4]
                    ]
                    g["ownerDetails"] = [
                        {
                            "userId": u,
                            "displayName": u,
                            "vramMib": round(float(m), 1),
                            "source": attr_source,
                        }
                        for u, m in sorted_owners
                    ]
                else:
                    g.pop("owners", None)
            if gpus:
                return gpus, user_ai
        except Exception:
            pass

    npu_bin = shutil.which("npu-smi")
    if npu_bin:
        try:
            npu_out = check_output_text([npu_bin, "info"], timeout=3.5)
            gpus = []
            lines = npu_out.splitlines()
            idx_counter = 0
            npu_id_to_idx = {}
            per_npu_user_mib = {}
            per_npu_procs = {}
            i = 0
            while i < len(lines):
                ln = lines[i]
                m_top = re.match(r"^\|\s*(\d+)\s+([A-Za-z0-9_-]+)\s+\|\s*OK\s*\|", ln)
                if m_top and i + 1 < len(lines):
                    npu_id = int(m_top.group(1))
                    npu_name = "Ascend %s" % m_top.group(2)
                    ln2 = lines[i + 1]
                    m_mem = re.findall(r"(\d+)\s*/\s*(\d+)", ln2)
                    v_used, v_tot = (float(m_mem[-1][0]), float(m_mem[-1][1])) if m_mem else (0.0, 0.0)
                    m_util = re.search(r"\|\s*(\d+)\s+(\d+)\s*\/\s*\d+", ln2)
                    ai_util = float(m_util.group(1)) if m_util else None
                    npu_id_to_idx[npu_id] = idx_counter
                    gpus.append(
                        {
                            "index": idx_counter,
                            "name": npu_name[:48],
                            "vendor": "ascend",
                            "utilPct": ai_util,
                            "vramUsedMib": v_used,
                            "vramTotalMib": v_tot,
                            "tempC": None,
                            "powerW": None,
                            "activeProcs": 0,
                        }
                    )
                    idx_counter += 1
                    i += 2
                    continue
                m_proc = re.match(r"^\|\s*(\d+)\s+\d+\s+\|\s*(\d+)\s+\|.*\|\s*(\d+)\s*\|", ln)
                if m_proc:
                    npu_id = int(m_proc.group(1))
                    pid = int(m_proc.group(2))
                    mem_mb = float(m_proc.group(3))
                    uname = lookup_pid_owner(pid, pid_to_user)
                    card_idx = npu_id_to_idx.get(npu_id, npu_id)
                    per_npu_procs[card_idx] = per_npu_procs.get(card_idx, 0) + 1
                    per_npu_user_mib.setdefault(card_idx, {})[uname] = (
                        per_npu_user_mib.get(card_idx, {}).get(uname, 0.0) + mem_mb
                    )
                    ua = user_ai.setdefault(uname, {"cards": set(), "vramMib": 0.0, "procs": 0})
                    ua["cards"].add(card_idx)
                    ua["vramMib"] += mem_mb
                    ua["procs"] += 1
                i += 1
            for g in gpus:
                c_idx = g["index"]
                g["activeProcs"] = per_npu_procs.get(c_idx, 0)
                owners_map = per_npu_user_mib.get(c_idx, {})
                if owners_map:
                    sorted_owners = sorted(owners_map.items(), key=lambda kv: kv[1], reverse=True)
                    g["owners"] = [
                        ("%s (%.1fG)" % (u, m / 1024.0)) if m >= 100 else u
                        for u, m in sorted_owners[:4]
                    ]
            if gpus:
                return gpus, user_ai
        except Exception:
            pass

    rocm_bin = find_smi_binary(("hy-smi", "rocm-smi"))
    if rocm_bin:
        try:
            rocm_out = check_output_text(
                [rocm_bin, "--showproductname", "--showuse", "--showmeminfo", "vram", "--showtemp", "--json"],
                timeout=3.0,
            )
            rocm_json = json.loads(rocm_out)
            gpus = []
            for idx, (card_key, card_val) in enumerate(sorted(rocm_json.items())):
                if not card_key.startswith("card") or not isinstance(card_val, dict):
                    continue
                name = str(card_val.get("Card series") or card_val.get("Card model") or ("ROCm GPU %d" % idx))
                util = parse_opt_float(str(card_val.get("GPU use (%)", "")))
                v_used_b = parse_opt_float(str(card_val.get("VRAM Total Used Memory (B)", "")))
                v_tot_b = parse_opt_float(str(card_val.get("VRAM Total Memory (B)", "")))
                temp = parse_opt_float(str(card_val.get("Temperature (Sensor edge) (C)", "")))
                gpus.append(
                    {
                        "index": idx,
                        "name": name[:48],
                        "vendor": "amd",
                        "utilPct": util,
                        "vramUsedMib": round(v_used_b / (1024.0 * 1024.0), 1) if v_used_b is not None else None,
                        "vramTotalMib": round(v_tot_b / (1024.0 * 1024.0), 1) if v_tot_b is not None else None,
                        "tempC": temp,
                        "powerW": None,
                        "activeProcs": None,
                    }
                )
            if gpus:
                return gpus, user_ai
        except Exception:
            pass

    if (
        platform.system().lower() == "darwin"
        and platform.machine().lower() in ("arm64", "aarch64")
        and env_str("REPORT_APPLE_GPU", "1") not in ("0", "false", "no")
    ):
        try:
            chip = (cpu_brand or "").strip()
            gpu_cores = None
            hw_cache_path = _resolve_hw_cache_path()
            if boot_sec is not None and hw_cache_path.is_file():
                try:
                    hw_cached = json.loads(hw_cache_path.read_text(encoding="utf-8"))
                    if (
                        isinstance(hw_cached, dict)
                        and hw_cached.get("bootSec") == boot_sec
                        and hw_cached.get("chip")
                    ):
                        chip = chip or str(hw_cached["chip"])
                        gc_val = hw_cached.get("gpuCores")
                        if isinstance(gc_val, int):
                            gpu_cores = gc_val
                except Exception:
                    pass
            if not chip:
                chip = check_output_text(["sysctl", "-n", "machdep.cpu.brand_string"], timeout=1.5).strip()
            if gpu_cores is None:
                try:
                    ioreg_out = check_output_text(["ioreg", "-r", "-d", "1", "-c", "IOAccelerator"], timeout=2.0)
                    m_cores = re.search(r'"gpu-core-count"\s*=\s*(\d+)', ioreg_out)
                    if m_cores:
                        gpu_cores = int(m_cores.group(1))
                except Exception:
                    pass
                if boot_sec is not None and chip:
                    try:
                        _atomic_write_json(
                            hw_cache_path,
                            {"bootSec": boot_sec, "chip": chip, "gpuCores": gpu_cores},
                        )
                    except Exception:
                        pass
            label = ("%s (%d-core GPU)" % (chip, gpu_cores)) if gpu_cores else ("%s Unified GPU" % chip)
            mem_used = max(0.0, round(mem_total_mib - mem_avail_mib, 1)) if mem_total_mib > 0 else None
            return [
                {
                    "index": 0,
                    "name": label[:48],
                    "vendor": "apple",
                    "utilPct": None,
                    "vramUsedMib": mem_used,
                    "vramTotalMib": round(mem_total_mib, 1) if mem_total_mib > 0 else None,
                    "tempC": None,
                    "powerW": None,
                    "activeProcs": None,
                }
            ], user_ai
        except Exception:
            pass

    return [], user_ai


def read_mount_table():
    mounts = {}
    proc_mounts = ROOT_FS / "proc" / "mounts"
    if proc_mounts.is_file():
        try:
            for ln in proc_mounts.read_text(encoding="utf-8", errors="replace").splitlines():
                parts = ln.split()
                if len(parts) >= 3:
                    mounts[parts[1]] = (parts[0], parts[2].lower())
        except Exception:
            pass
    return mounts


def lookup_mount_entry(target, mount_table):
    if not mount_table:
        return None
    try:
        resolved = str(target.resolve())
    except Exception:
        resolved = str(target)
    best_mp = ""
    best_entry = None
    for mp, entry in mount_table.items():
        if resolved == mp or (mp != os.sep and resolved.startswith(mp + os.sep)):
            if len(mp) > len(best_mp):
                best_mp = mp
                best_entry = entry
    return best_entry


def resolve_shared_key_for_path(target, mount_table):
    entry = lookup_mount_entry(target, mount_table)
    if entry and entry[1] in NETWORK_FSTYPES:
        return "%s:%s" % (entry[1], entry[0])
    return None


def read_dir_rbytes_fast(dir_path, zfs_used_by_mount):
    """O(1) zero-scan directory byte reader for ICFS / CephFS (rbytes xattr) and ZFS datasets."""
    p_str = str(dir_path)
    if p_str in zfs_used_by_mount:
        return zfs_used_by_mount[p_str]
    try:
        rp = str(dir_path.resolve())
        if rp in zfs_used_by_mount:
            return zfs_used_by_mount[rp]
    except Exception:
        pass

    if hasattr(os, "getxattr"):
        for attr in ("ceph.dir.rbytes", "icfs.dir.rbytes", "user.icfs.dir.rbytes", "user.ceph.dir.rbytes"):
            try:
                raw = os.getxattr(p_str, attr)
                val_str = raw.decode("utf-8", errors="ignore").strip()
                if val_str.isdigit():
                    return int(val_str)
            except OSError:
                continue
        return None

    getfattr_bin = shutil.which("getfattr")
    if getfattr_bin:
        for attr in ("icfs.dir.rbytes", "ceph.dir.rbytes"):
            try:
                rc, out, _ = run_text_cmd([getfattr_bin, "--only-values", "-n", attr, p_str], timeout=1.5)
                if rc == 0 and out.strip().isdigit():
                    return int(out.strip())
            except Exception:
                continue
    return None


def read_zfs_dataset_used_map(mount_table=None):
    if mount_table and not any(ft == "zfs" for _, ft in mount_table.values()):
        return {}
    zfs_bin = shutil.which("zfs")
    if not zfs_bin:
        return {}
    out_map = {}
    try:
        rc, out, _ = run_text_cmd([zfs_bin, "list", "-Hp", "-o", "mountpoint,used"], timeout=2.5)
        if rc == 0:
            for ln in out.splitlines():
                parts = ln.strip().split("\t")
                if len(parts) == 2 and parts[0].startswith(os.sep) and parts[1].isdigit():
                    out_map[parts[0]] = int(parts[1])
    except Exception:
        pass
    return out_map


def collect_storage_volumes(hostname, disks_spec, mount_table):
    volumes = []
    extra_metrics = {}
    any_degraded = False
    seen_devs = set()
    seen_shared = set()
    ignored_prefixes = tuple(
        str(ROOT_FS / seg) for seg in ("boot", "snap", "run", "sys", "proc", "dev")
    ) + (str(ROOT_FS / "var" / "lib" / "docker"),)

    candidates = [(os.sep, "系统根盘", True)]
    if disks_spec:
        for raw_item in disks_spec.split(","):
            item = raw_item.strip()
            if not item:
                continue
            if "=" in item:
                p_str, lbl = item.split("=", 1)
                candidates.append((p_str.strip(), lbl.strip() or p_str.strip(), True))
            else:
                candidates.append((item, item, True))
    else:
        for mp, (src, fstype) in sorted(mount_table.items()):
            if mp == os.sep or mp.startswith(ignored_prefixes):
                continue
            if fstype in NETWORK_FSTYPES or fstype in LOCAL_DATA_FSTYPES:
                candidates.append((mp, Path(mp).name or mp, False))

    for mount_str, label, explicit in candidates:
        p = Path(mount_str).expanduser()
        if not p.exists():
            if explicit and mount_str != os.sep:
                extra_metrics["存储 · %s" % label] = "未挂载 (%s)" % mount_str
                any_degraded = True
            continue
        try:
            st = p.stat()
            shared_key = resolve_shared_key_for_path(p, mount_table)
            if not explicit:
                if shared_key and shared_key in seen_shared:
                    continue
                if not shared_key and st.st_dev in seen_devs:
                    continue
            du = shutil.disk_usage(str(p))
            if du.total <= 0:
                continue
            total_gib = round(du.total / (1024.0 ** 3), 1)
            if not explicit and total_gib < 20.0:
                continue
            seen_devs.add(st.st_dev)
            if shared_key:
                seen_shared.add(shared_key)

            used_gib = round(du.used / (1024.0 ** 3), 1)
            pct = round((du.used / du.total) * 100.0, 1)
            if pct >= 92.0:
                any_degraded = True
            cap_label = ("%.1f TiB" % (total_gib / 1024.0)) if total_gib >= 1024.0 else ("%.0f GiB" % total_gib)
            bracket_m = re.match(r"^(.*?)\s*\[([^\]]+)\]\s*$", label)
            short_title = bracket_m.group(1).strip() if bracket_m else label
            health_tag = bracket_m.group(2).strip() if bracket_m else ""
            vol_entry = {
                "id": ("vol-%s-%s" % (slugify(hostname), slugify(label)))[:48],
                "mount": mount_str,
                "label": label,
                "shortTitle": short_title,
                "fullTitle": "%s (%s)" % (short_title, cap_label) if cap_label not in short_title else short_title,
                "capacityLabel": cap_label,
                "healthTag": health_tag,
                "onlineNodes": 1,
                "totalNodes": 1,
                "usedGib": used_gib,
                "totalGib": total_gib,
                "usedPct": pct,
                "hostName": hostname,
            }
            if shared_key:
                vol_entry["sharedKey"] = shared_key
            volumes.append(vol_entry)
            if mount_str != os.sep:
                extra_metrics["存储 · %s" % label] = "%s / %s GiB (%s%%)" % (used_gib, total_gib, pct)
        except OSError:
            if explicit and mount_str != os.sep:
                extra_metrics["存储 · %s" % label] = "读取失败"
                any_degraded = True

    return volumes, extra_metrics, any_degraded


def collect_user_storage_cached(human_users, homes_by_user, mount_table):
    """Per-user storage accounting: O(1) xattr/ZFS first; bounded cached du only on local <20TiB volumes."""
    if env_str("PROBE_DISABLE_USER_STORAGE") in ("1", "true", "yes"):
        return {}
    sys_name = platform.system().lower()
    user_dirs_spec = env_str("PROBE_USER_STORAGE_DIRS")
    if sys_name == "darwin" and not user_dirs_spec:
        return {}

    try:
        ttl_sec = max(60, int(env_str("PROBE_STORAGE_SCAN_TTL_SEC", "1800")))
    except ValueError:
        ttl_sec = 1800

    try:
        max_du_tib = float(env_str("PROBE_MAX_DU_VOLUME_TIB", "20"))
    except ValueError:
        max_du_tib = 20.0
    allow_large_du = env_str("PROBE_ALLOW_LARGE_DU") in ("1", "true", "yes")

    uid_num = os.getuid() if hasattr(os, "getuid") else 0
    cache_path = Path(tempfile.gettempdir()) / ("opl-probe-user-storage-%d.json" % uid_num)
    now_ts = time.time()
    if cache_path.is_file():
        try:
            cached = json.loads(cache_path.read_text(encoding="utf-8"))
            if (
                isinstance(cached, dict)
                and cached.get("spec") == user_dirs_spec
                and isinstance(cached.get("ts"), (int, float))
                and now_ts - float(cached["ts"]) < ttl_sec
                and isinstance(cached.get("users"), dict)
            ):
                return cached["users"]
        except Exception:
            pass

    roots_to_scan = []
    if user_dirs_spec:
        for raw_item in user_dirs_spec.split(","):
            item = raw_item.strip()
            if not item:
                continue
            if "=" in item:
                p_s, lbl = item.split("=", 1)
                roots_to_scan.append((Path(p_s.strip()).expanduser(), lbl.strip() or p_s.strip()))
            else:
                p_obj = Path(item).expanduser()
                roots_to_scan.append((p_obj, p_obj.name or item))
    else:
        parent_counts = {}
        for u, hp in homes_by_user.items():
            if u in human_users and hp.parent.is_dir() and str(hp.parent) != os.sep:
                parent_counts[hp.parent] = parent_counts.get(hp.parent, 0) + 1
        for parent_dir in sorted(parent_counts, key=lambda k: parent_counts[k], reverse=True)[:2]:
            roots_to_scan.append((parent_dir, "主目录"))

    per_user = {}
    zfs_map = read_zfs_dataset_used_map(mount_table)
    du_bin = shutil.which("du")
    ignored = get_ignored_users()

    for root_dir, root_label in roots_to_scan:
        if not root_dir.is_dir():
            continue
        shared_key = resolve_shared_key_for_path(root_dir, mount_table)
        mount_entry = lookup_mount_entry(root_dir, mount_table)
        is_network_fs = bool(mount_entry and mount_entry[1] in NETWORK_FSTYPES)

        vol_tib = 0.0
        try:
            vol_tib = shutil.disk_usage(str(root_dir)).total / (1024.0 ** 4)
        except OSError:
            pass

        subdirs_needing_du = []
        try:
            for child in root_dir.iterdir():
                if child.name.startswith(".") or child.name in ignored or not child.is_dir():
                    continue
                if not user_dirs_spec and human_users and child.name not in human_users:
                    continue
                fast_bytes = read_dir_rbytes_fast(child, zfs_map)
                if fast_bytes is not None:
                    gib = round(fast_bytes / (1024.0 ** 3), 2)
                    if gib >= 0.05:
                        item_rec = {"label": root_label, "usedGib": gib}
                        if shared_key:
                            item_rec["sharedKey"] = "%s:%s:%s" % (shared_key, child.name, root_label)
                        per_user.setdefault(child.name, []).append(item_rec)
                else:
                    subdirs_needing_du.append(child)
        except OSError:
            continue

        # Petabyte safety guardrail: never run recursive du across network mounts or >=20 TiB pools unless explicitly forced
        if not subdirs_needing_du or not du_bin:
            continue
        if (is_network_fs or vol_tib >= max_du_tib) and not allow_large_du:
            continue

        try:
            _, stdout_text, _ = run_text_cmd(
                [du_bin, "-sk"] + [str(d) for d in subdirs_needing_du[:64]],
                timeout=10.0,
            )
            for ln in stdout_text.splitlines():
                parts = ln.strip().split(None, 1)
                if len(parts) != 2 or not parts[0].isdigit():
                    continue
                gib = round(int(parts[0]) / (1024.0 * 1024.0), 2)
                if gib < 0.05:
                    continue
                uname = Path(parts[1].strip()).name
                if uname in ignored:
                    continue
                item_rec = {"label": root_label, "usedGib": gib}
                if shared_key:
                    item_rec["sharedKey"] = "%s:%s:%s" % (shared_key, uname, root_label)
                per_user.setdefault(uname, []).append(item_rec)
        except Exception:
            continue

    try:
        cache_path.write_text(
            json.dumps({"ts": now_ts, "spec": user_dirs_spec, "users": per_user}, ensure_ascii=False),
            encoding="utf-8",
        )
    except Exception:
        pass
    return per_user


def build_user_resources_list(hostname, user_proc_stats, user_ai_stats, user_storage_map):
    ignored = get_ignored_users()
    all_users = (set(user_proc_stats.keys()) | set(user_ai_stats.keys()) | set(user_storage_map.keys())) - ignored
    rows = []
    for uname in all_users:
        p = user_proc_stats.get(uname, {})
        a = user_ai_stats.get(uname, {})
        s_items = user_storage_map.get(uname, [])

        cpu_pct = round(float(p.get("cpuPct", 0.0)), 1)
        cpu_cores = round(cpu_pct / 100.0, 2)
        mem_gib = round(float(p.get("rssKib", 0)) / (1024.0 * 1024.0), 2)
        ai_cards = len(a.get("cards", set()))
        ai_vram_gib = round(float(a.get("vramMib", 0.0)) / 1024.0, 2)
        proc_cnt = max(int(p.get("procCount", 0)), int(a.get("procs", 0)))
        storage_gib = round(sum(float(x["usedGib"]) for x in s_items), 2) if s_items else None

        if ai_cards == 0 and ai_vram_gib == 0 and cpu_cores < 0.05 and mem_gib < 0.2 and not storage_gib:
            continue

        display_user = "root (容器/系统)" if uname == "root" else uname
        top_cmd = str(p.get("topCommand") or "")
        attr_src = str(p.get("source") or ("cgroup_v2" if (ROOT_FS / "sys" / "fs" / "cgroup" / "cgroup.controllers").is_file() else "ps"))
        host_usage_entry = {
            "cpuCores": cpu_cores,
            "memGib": mem_gib,
            "gpuCards": ai_cards,
            "gpuVramMib": round(float(a.get("vramMib", 0.0)), 1),
            "procCount": proc_cnt,
            "source": attr_src,
        }
        if top_cmd:
            host_usage_entry["topCommand"] = top_cmd
        entry = {
            "userId": uname,
            "displayName": display_user,
            "user": display_user,
            "cpuCoresUsed": cpu_cores,
            "cpuPct": cpu_pct,
            "memUsedGib": mem_gib,
            "aiCardCount": ai_cards,
            "aiVramUsedGib": ai_vram_gib,
            "storageUsedGib": storage_gib,
            "procCount": proc_cnt,
            "activeHosts": [hostname],
            "hostUsage": {
                hostname: host_usage_entry,
            },
        }
        if s_items:
            entry["storageBreakdown"] = s_items
        if top_cmd:
            entry["topCommand"] = top_cmd
        rows.append(entry)

    rows.sort(
        key=lambda r: (
            r["aiVramUsedGib"],
            r["aiCardCount"],
            r["cpuCoresUsed"],
            r["storageUsedGib"] or 0.0,
            r["memUsedGib"],
        ),
        reverse=True,
    )
    return rows


def read_host_vitals():
    try:
        load1, load5, load15 = os.getloadavg()
    except OSError:
        load1 = load5 = load15 = 0.0

    cpu_count = max(1, os.cpu_count() or 1)
    cpu_pct = round(min(100.0, (load1 / cpu_count) * 100.0), 1)
    s1 = _read_linux_proc_stat_totals()
    if s1 is not None:
        time.sleep(0.05)
        s2 = _read_linux_proc_stat_totals()
        if s2 is not None and (s2[0] - s1[0]) > 0:
            busy_delta = max(0, (s2[0] - s1[0]) - (s2[1] - s1[1]))
            cpu_pct = round(min(100.0, (busy_delta / float(s2[0] - s1[0])) * 100.0), 1)
    mem_total_mib = 0.0
    mem_avail_mib = 0.0
    temp_c = None
    uptime_sec = None
    boot_sec = None
    cpu_brand = None
    human_users, homes_by_user, uid_to_user = _load_passwd_maps()
    pid_to_user = {}
    user_proc_stats = {}

    sys_name = platform.system().lower()
    if sys_name == "linux":
        try:
            meminfo = (ROOT_FS / "proc" / "meminfo").read_text(encoding="utf-8")
            mt = re.search(r"^MemTotal:\s+(\d+)\s+kB", meminfo, re.M)
            ma = re.search(r"^MemAvailable:\s+(\d+)\s+kB", meminfo, re.M)
            if mt:
                mem_total_mib = round(int(mt.group(1)) / 1024.0, 1)
            if ma:
                mem_avail_mib = round(int(ma.group(1)) / 1024.0, 1)
        except Exception:
            pass
        try:
            up_raw = (ROOT_FS / "proc" / "uptime").read_text(encoding="utf-8").split()[0]
            uptime_sec = int(float(up_raw))
        except Exception:
            pass
        thermal_root = ROOT_FS / "sys" / "class" / "thermal"
        if thermal_root.is_dir():
            for z in sorted(thermal_root.glob("thermal_zone*/temp")):
                try:
                    val = int(z.read_text(encoding="utf-8").strip())
                    if 15000 <= val <= 115000:
                        temp_c = round(val / 1000.0, 1)
                        break
                except Exception:
                    continue
        pid_to_user, user_proc_stats = collect_process_table(human_users, uid_to_user)
    elif sys_name == "darwin":
        try:
            mem_bytes = os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES")
            if mem_bytes > 0:
                mem_total_mib = round(mem_bytes / (1024.0 * 1024.0), 1)
        except Exception:
            pass

        sysctl_keys = ["kern.boottime"]
        if mem_total_mib <= 0:
            sysctl_keys.append("hw.memsize")
        if platform.machine().lower() in ("arm64", "aarch64"):
            sysctl_keys.append("machdep.cpu.brand_string")

        # Overlap slow `ps` scan with lightweight `vm_stat` and batched `sysctl`.
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            fut_ps = pool.submit(collect_process_table, human_users, uid_to_user)
            fut_vm = pool.submit(check_output_text, ["vm_stat"], 2.0)
            fut_sc = pool.submit(_read_darwin_sysctl_batch, sysctl_keys)
            try:
                pid_to_user, user_proc_stats = fut_ps.result()
            except Exception:
                pid_to_user, user_proc_stats = {}, {}
            sc_map = fut_sc.result()
            if mem_total_mib <= 0 and sc_map.get("hw.memsize", "").isdigit():
                mem_total_mib = round(int(sc_map["hw.memsize"]) / (1024.0 * 1024.0), 1)
            cpu_brand = sc_map.get("machdep.cpu.brand_string") or None
            bt_raw = sc_map.get("kern.boottime", "")
            m_bt = re.search(r"sec\s*=\s*(\d+)", bt_raw)
            if m_bt:
                boot_sec = int(m_bt.group(1))
                uptime_sec = max(0, int(time.time()) - boot_sec)
            try:
                vm_out = fut_vm.result()
                ps_m = re.search(r"page size of (\d+) bytes", vm_out)
                page_size = int(ps_m.group(1)) if ps_m else 16384
                free_pages = 0
                for key in ("Pages free", "Pages inactive", "Pages speculative"):
                    m = re.search(r"%s:\s+(\d+)\." % key, vm_out)
                    if m:
                        free_pages += int(m.group(1))
                mem_avail_mib = round(min(mem_total_mib, (free_pages * page_size) / (1024.0 * 1024.0)), 1)
            except Exception:
                pass
    else:
        pid_to_user, user_proc_stats = collect_process_table(human_users, uid_to_user)

    try:
        du = shutil.disk_usage(os.sep)
        disk_used_pct = round((du.used / du.total) * 100.0, 1) if du.total > 0 else 0.0
    except OSError:
        disk_used_pct = 0.0

    gpus, user_ai_stats = read_ai_accelerators(
        mem_total_mib,
        mem_avail_mib,
        pid_to_user,
        cpu_brand=cpu_brand,
        boot_sec=boot_sec,
    )

    if temp_c is None and gpus:
        gpu_temps = [float(g["tempC"]) for g in gpus if isinstance(g.get("tempC"), (int, float))]
        if gpu_temps:
            temp_c = round(max(gpu_temps), 1)

    return {
        "cpuCount": cpu_count,
        "load1": round(load1, 2),
        "load5": round(load5, 2),
        "load15": round(load15, 2),
        "cpuPct": cpu_pct,
        "memTotalMib": mem_total_mib,
        "memAvailMib": mem_avail_mib,
        "diskUsedPct": disk_used_pct,
        "tempC": temp_c,
        "uptimeSec": uptime_sec,
        "gpus": gpus,
        "humanUsers": human_users,
        "homesByUser": homes_by_user,
        "userProcStats": user_proc_stats,
        "userAiStats": user_ai_stats,
    }


def summarize_gpus_headline(gpus):
    if not gpus:
        return "", {}
    metrics = {}
    if len(gpus) == 1 and gpus[0].get("vendor") == "apple":
        g = gpus[0]
        v_used = g.get("vramUsedMib")
        v_tot = g.get("vramTotalMib")
        if isinstance(v_used, (int, float)) and isinstance(v_tot, (int, float)) and v_tot > 0:
            pct = round((v_used / v_tot) * 100.0, 1)
            metrics["统一内存 GPU"] = "%s · %.1f / %.1f GiB (%.1f%%)" % (
                g["name"],
                v_used / 1024.0,
                v_tot / 1024.0,
                pct,
            )
        else:
            metrics["统一内存 GPU"] = str(g["name"])
        return str(g["name"]), metrics

    idle_cards = 0
    low_util_hold_cards = 0
    total_vram_used = 0.0
    total_vram_cap = 0.0
    first_name = str(gpus[0].get("name") or "AI 卡")
    same_model = all(str(g.get("name")) == first_name for g in gpus)
    model_summary = (
        ("%d× %s" % (len(gpus), first_name))
        if (len(gpus) > 1 and same_model)
        else (first_name if len(gpus) == 1 else ("%d× AI 加速卡" % len(gpus)))
    )

    for g in gpus:
        u = g.get("utilPct")
        vu = g.get("vramUsedMib")
        vt = g.get("vramTotalMib")
        vpct = (
            (float(vu) / float(vt) * 100.0)
            if isinstance(vu, (int, float)) and isinstance(vt, (int, float)) and vt > 0
            else 0.0
        )
        if (u is None or float(u) < 15.0) and vpct < 15.0:
            idle_cards += 1
        elif u is not None and float(u) <= 5.0 and (vpct >= 15.0 or (isinstance(vu, (int, float)) and float(vu) >= 2048.0)):
            low_util_hold_cards += 1

        if isinstance(vu, (int, float)) and isinstance(vt, (int, float)) and vt > 0:
            total_vram_used += float(vu)
            total_vram_cap += float(vt)
        bits = [str(g.get("name") or "GPU")]
        if isinstance(u, (int, float)):
            bits.append("算力 %.0f%%" % float(u))
        if isinstance(vu, (int, float)) and isinstance(vt, (int, float)) and vt > 0:
            bits.append("显存 %.1f/%.1f GiB" % (float(vu) / 1024.0, float(vt) / 1024.0))
        if isinstance(g.get("tempC"), (int, float)):
            bits.append("%.0f°C" % float(g["tempC"]))
        owners = g.get("owners")
        if isinstance(owners, list) and owners:
            bits.append("占用: " + ", ".join(str(o) for o in owners))
        metrics["AI 卡 #%s" % g.get("index", 0)] = " · ".join(bits)

    vram_str = (
        "显存 %.1f/%.1f GiB" % (total_vram_used / 1024.0, total_vram_cap / 1024.0)
        if total_vram_cap > 0
        else ""
    )
    hold_str = (" · %d张占显存低算力" % low_util_hold_cards) if low_util_hold_cards > 0 else ""
    headline = "%s (空闲 %d/%d%s%s)" % (
        model_summary,
        idle_cards,
        len(gpus),
        hold_str,
        (" · " + vram_str) if vram_str else "",
    )
    return headline, metrics


VALID_CATEGORIES = {"gateway", "router", "pve", "nas", "service", "power", "compute"}


def parse_custom_nodes(spec):
    nodes = []
    if not spec:
        return nodes
    for raw_item in spec.split(","):
        item = raw_item.strip()
        if not item:
            continue
        if "=" in item:
            name, target_spec = item.split("=", 1)
            name = name.strip()
            target_spec = target_spec.strip()
        else:
            name = item
            target_spec = item

        category = "service"
        if "@" in target_spec and not target_spec.startswith(("http://", "https://")):
            target_spec, cat_cand = target_spec.rsplit("@", 1)
            cat_cand = cat_cand.strip().lower()
            if cat_cand == "compute":
                category = "pve"
            elif cat_cand in VALID_CATEGORIES:
                category = cat_cand
        elif "@" in target_spec and target_spec.startswith(("http://", "https://")):
            last_at = target_spec.rfind("@")
            slash_pos = target_spec.find("//")
            if last_at > slash_pos + 2:
                cand = target_spec[last_at + 1 :].strip().lower()
                if cand in VALID_CATEGORIES or cand == "compute":
                    target_spec = target_spec[:last_at]
                    category = "pve" if cand == "compute" else cand

        node_id = ("custom-%s" % slugify(name))[:48]
        if target_spec.startswith(("http://", "https://")):
            parsed = urllib.parse.urlparse(target_spec)
            ip_label = parsed.hostname or target_spec
            ok, ms, detail = http_probe(target_spec)
        else:
            if ":" in target_spec:
                host_part, port_str = target_spec.rsplit(":", 1)
                try:
                    port = int(port_str)
                except ValueError:
                    port = 22
                ip_label = host_part.strip()
                ms = tcp_rtt_ms(ip_label, port)
                ok = ms is not None
                detail = ("TCP :%d 在线" % port) if ok else ("TCP :%d 不可达" % port)
            else:
                ip_label = target_spec.strip()
                ms = ping_or_tcp_ms(ip_label)
                ok = ms is not None
                detail = "网络可达" if ok else "探活超时"

        nodes.append(
            {
                "id": node_id,
                "name": name,
                "category": category if category in (VALID_CATEGORIES - {"compute"}) else "service",
                "ip": ip_label,
                "ok": ok,
                "state": "operational" if ok else "outage",
                "latencyMs": ms,
                "summary": detail + ((" · %sms" % ms) if ms is not None else ""),
                "metrics": {
                    "探测目标": target_spec,
                    "状态": detail,
                },
            }
        )
    return nodes


def parse_backup_dirs(spec):
    results = []
    if not spec:
        return results
    now_ts = time.time()
    for idx, raw_item in enumerate(spec.split(",")):
        item = raw_item.strip()
        if not item:
            continue
        name, rhs = item.split("=", 1) if "=" in item else (Path(item).name or ("Backup %d" % (idx + 1)), item)
        max_hours = 26.0
        if ":" in rhs:
            maybe_path, maybe_hrs = rhs.rsplit(":", 1)
            try:
                max_hours = float(maybe_hrs)
                rhs = maybe_path
            except ValueError:
                pass
        target_path = Path(rhs.strip()).expanduser()
        b_id = ("backup-%d-%s" % (idx + 1, slugify(name)))[:48]
        if not target_path.exists():
            results.append(
                {
                    "id": b_id,
                    "name": name.strip(),
                    "ok": False,
                    "detail": "路径不存在或未挂载：%s" % target_path,
                }
            )
            continue

        latest_mtime = 0.0
        latest_file = ""
        latest_size = 0
        try:
            if target_path.is_file():
                st = target_path.stat()
                latest_mtime = st.st_mtime
                latest_file = target_path.name
                latest_size = st.st_size
            else:
                for child in target_path.iterdir():
                    if child.name.startswith("."):
                        continue
                    try:
                        st = child.stat()
                        if st.st_mtime > latest_mtime:
                            latest_mtime = st.st_mtime
                            latest_file = child.name
                            latest_size = st.st_size if child.is_file() else 0
                    except OSError:
                        continue
        except OSError as e:
            results.append({"id": b_id, "name": name.strip(), "ok": False, "detail": "读取失败：%s" % e})
            continue

        if latest_mtime <= 0:
            results.append({"id": b_id, "name": name.strip(), "ok": False, "detail": "目录为空：%s" % target_path})
            continue

        age_hours = round(max(0.0, (now_ts - latest_mtime) / 3600.0), 1)
        ok = age_hours <= max_hours
        results.append(
            {
                "id": b_id,
                "name": name.strip(),
                "ok": ok,
                "ageHours": age_hours,
                "sizeBytes": latest_size or None,
                "latestFile": latest_file or None,
                "detail": "最近更新 %sh 前（阈值 %gh）" % (age_hours, max_hours),
            }
        )
    return results


def fetch_unifi_sites(api_key):
    if not api_key:
        return []
    headers = {"X-API-KEY": api_key, "Accept": "application/json", "User-Agent": "opl-private-probe/1.3"}
    try:
        req_h = urllib.request.Request("https://api.ui.com/v1/hosts", headers=headers)
        with urllib.request.urlopen(req_h, timeout=8) as r:
            hosts_data = json.loads(r.read().decode("utf-8")).get("data", [])
        req_d = urllib.request.Request("https://api.ui.com/v1/devices", headers=headers)
        with urllib.request.urlopen(req_d, timeout=8) as r:
            devs_data = json.loads(r.read().decode("utf-8")).get("data", [])
    except Exception:
        return []

    devs_by_host = {}
    for entry in devs_data:
        hid = str(entry.get("hostId", ""))
        raw_devs = entry.get("devices", []) if isinstance(entry.get("devices"), list) else []
        mapped = []
        for d in raw_devs:
            mapped.append(
                {
                    "name": str(d.get("name") or d.get("model") or "Device"),
                    "model": str(d.get("model") or "UniFi"),
                    "shortname": str(d.get("shortname") or d.get("model") or "DEV"),
                    "ip": str(d.get("ip") or ""),
                    "status": str(d.get("status") or "online"),
                    "productLine": str(d.get("productLine") or "network"),
                    "version": str(d.get("version") or ""),
                    "isConsole": bool(d.get("isConsole")),
                }
            )
        devs_by_host[hid] = mapped

    sites = []
    for h in hosts_data:
        hid = str(h.get("id") or "")
        rep = h.get("reportedState") if isinstance(h.get("reportedState"), dict) else {}
        name = str(rep.get("hostname") or rep.get("name") or hid or "Site")
        hw = rep.get("hardware") if isinstance(rep.get("hardware"), dict) else {}
        model = str(hw.get("shortname") or hw.get("name") or "UniFi Gateway")
        version = str(rep.get("version") or "")
        devs = devs_by_host.get(hid, [])
        online = sum(1 for d in devs if d["status"].lower() == "online")
        total = max(len(devs), 1)
        connected = str(rep.get("state") or "connected").lower() in ("connected", "online", "ready")
        sites.append(
            {
                "id": slugify(name),
                "name": name,
                "model": model,
                "version": version,
                "connected": connected,
                "state": "operational" if connected and online == len(devs) else ("degraded" if connected else "outage"),
                "deviceTotal": total,
                "deviceOnline": online if devs else (1 if connected else 0),
                "coreDevices": [],
                "devices": devs,
            }
        )
    return sites


def build_payload():
    now_iso = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    hostname = env_str("COLLECTOR_HOST") or socket.gethostname().split(".")[0] or "private-node"
    display_name = env_str("HOST_DISPLAY_NAME") or hostname
    role_label = env_str("HOST_ROLE_LABEL") or "算力与采集节点"
    site_name = env_str("SPACE_SITE_NAME") or ("%s 监控空间" % hostname)
    lan_ip = detect_primary_lan_ip()

    mount_table = read_mount_table()
    vitals = read_host_vitals()
    storage_volumes, extra_disk_metrics, extra_disk_degraded = collect_storage_volumes(
        hostname,
        env_str("PROBE_DISKS"),
        mount_table,
    )
    user_storage_map = collect_user_storage_cached(
        vitals["humanUsers"],
        vitals["homesByUser"],
        mount_table,
    )
    user_resources = build_user_resources_list(
        hostname,
        vitals["userProcStats"],
        vitals["userAiStats"],
        user_storage_map,
    )
    gpu_headline, gpu_metrics = summarize_gpus_headline(vitals["gpus"])

    wan_rtt = tcp_rtt_ms("1.1.1.1", 443, timeout=1.5) or tcp_rtt_ms("223.5.5.5", 443, timeout=1.5)
    skip_gw = env_str("SKIP_DEFAULT_GATEWAY") in ("1", "true", "yes")
    gw_ip = None if skip_gw else (env_str("GATEWAY_IP") or detect_default_gateway())

    local_nodes = []
    if gw_ip:
        gw_rtt = ping_or_tcp_ms(gw_ip)
        gw_ok = gw_rtt is not None or wan_rtt is not None
        local_nodes.append(
            {
                "id": "lan-gateway",
                "name": env_str("GATEWAY_NAME") or "局域网默认网关",
                "category": "gateway",
                "ip": gw_ip,
                "ok": gw_ok,
                "state": "operational" if gw_ok else "degraded",
                "latencyMs": gw_rtt,
                "summary": ("默认路由网关 %s" % gw_ip) + ((" · %sms" % gw_rtt) if gw_rtt is not None else ""),
                "metrics": {
                    "网关地址": gw_ip,
                    "外网 RTT": ("%sms" % wan_rtt) if wan_rtt is not None else "探测中",
                },
            }
        )

    mem_used = max(0.0, vitals["memTotalMib"] - vitals["memAvailMib"])
    mem_pct = round((mem_used / vitals["memTotalMib"]) * 100.0, 1) if vitals["memTotalMib"] > 0 else 0.0
    gpu_hot = any(
        isinstance(g.get("tempC"), (int, float)) and float(g["tempC"]) >= 87.0
        for g in vitals["gpus"]
    )
    host_degraded = (
        vitals["diskUsedPct"] >= 92.0
        or mem_pct >= 94.0
        or extra_disk_degraded
        or gpu_hot
    )
    host_node_id = ("host-%s" % slugify(hostname))[:48]
    base_summary = "CPU %s%% · 内存 %s%% · 磁盘 %s%%" % (
        vitals["cpuPct"],
        mem_pct,
        vitals["diskUsedPct"],
    )
    full_summary = ("%s · %s" % (gpu_headline, base_summary)) if gpu_headline else base_summary

    node_metrics = {
        "节点角色": role_label,
        "操作系统": "%s %s (%d 核)" % (platform.system(), platform.machine(), vitals["cpuCount"]),
    }
    node_metrics.update(gpu_metrics)
    node_metrics["CPU 负载"] = "%s / %s / %s (%s%%)" % (
        vitals["load1"],
        vitals["load5"],
        vitals["load15"],
        vitals["cpuPct"],
    )
    node_metrics["内存"] = (
        ("%d / %d MiB (%s%%)" % (round(mem_used), round(vitals["memTotalMib"]), mem_pct))
        if vitals["memTotalMib"] > 0
        else "N/A"
    )
    node_metrics["根磁盘"] = "%s%%" % vitals["diskUsedPct"]
    node_metrics.update(extra_disk_metrics)
    if vitals["tempC"] is not None:
        node_metrics["最高温度"] = "%s°C" % vitals["tempC"]

    local_nodes.append(
        {
            "id": host_node_id,
            "name": display_name,
            "category": "pve",
            "ip": lan_ip,
            "ok": True,
            "state": "degraded" if host_degraded else "operational",
            "latencyMs": 0.1,
            "collectorHost": hostname,
            "summary": full_summary,
            "metrics": node_metrics,
        }
    )

    local_nodes.extend(parse_custom_nodes(env_str("PROBE_NODES")))
    backups = parse_backup_dirs(env_str("PROBE_BACKUPS"))

    sites = fetch_unifi_sites(env_str("UNIFI_API_KEY"))
    if not sites:
        nodes_online = sum(1 for n in local_nodes if n["ok"])
        sites = [
            {
                "id": "primary-home",
                "name": site_name,
                "model": "%s %s" % (platform.system(), platform.machine()),
                "connected": True,
                "state": "operational" if nodes_online == len(local_nodes) else "degraded",
                "deviceTotal": len(local_nodes),
                "deviceOnline": nodes_online,
                "wanSummary": ("本机 %s" % lan_ip) + ((" · 外网 %sms" % wan_rtt) if wan_rtt is not None else ""),
                "coreDevices": [],
                "devices": [],
            }
        ]

    host_vitals_entry = {
        "id": host_node_id,
        "nodeId": host_node_id,
        "hostName": hostname,
        "displayName": display_name,
        "roleLabel": role_label,
        "ip": lan_ip,
        "collectorHost": hostname,
        "isCollector": True,
        "ok": True,
        "state": "degraded" if host_degraded else "operational",
        "cpuCoresTotal": vitals["cpuCount"],
        "cpuUtilPct1m": vitals["cpuPct"],
        "load1": vitals["load1"],
        "load5": vitals["load5"],
        "load15": vitals["load15"],
        "cpuPct": vitals["cpuPct"],
        "memTotalMib": vitals["memTotalMib"],
        "memAvailMib": vitals["memAvailMib"],
        "diskUsedPct": vitals["diskUsedPct"],
        "tempC": vitals["tempC"],
        "uptimeSec": vitals["uptimeSec"],
    }
    if vitals["gpus"]:
        host_vitals_entry["gpus"] = vitals["gpus"]
    if storage_volumes:
        host_vitals_entry["storageVolumes"] = storage_volumes

    has_accel = any(g.get("vendor") != "apple" for g in (vitals.get("gpus") or []))
    hw_group = {
        "id": "hw-accel" if has_accel else "hw-cpu",
        "displayName": "Accelerator Nodes" if has_accel else "CPU Compute Nodes",
        "kind": "accelerator" if has_accel else "cpu",
        "nodeIds": [host_node_id],
        "specSummary": ("%d GPUs · %dC" % (len(vitals.get("gpus") or []), vitals["cpuCount"]))
        if has_accel
        else ("%d Cores" % vitals["cpuCount"]),
    }
    host_vitals_entry["hardwareGroup"] = hw_group["id"]
    node_mode_env = env_str("PROBE_NODE_MODE").strip().lower()
    if node_mode_env in ("interactive", "inference_service"):
        host_vitals_entry["nodeMode"] = node_mode_env

    payload = {
        "schemaVersion": 2,
        "collectorHost": hostname,
        "collectedAt": now_iso,
        "domains": {
            "compute": {
                "collectedAt": now_iso,
                "status": "degraded" if host_degraded else "ok",
                "staleAfterSec": 600,
                "error": "high_host_watermark" if host_degraded else "",
            },
            "storage": {
                "collectedAt": now_iso,
                "status": "degraded" if extra_disk_degraded else "ok",
                "staleAfterSec": 1800,
                "error": "volume_degraded_or_unmounted" if extra_disk_degraded else "",
            },
        },
        "hardwareGroups": [hw_group],
        "wan": {
            "status": "online" if wan_rtt is not None else "unknown",
            "downloadMbps": None,
            "uploadMbps": None,
            "latencyMs": wan_rtt,
            "clients": len(local_nodes),
            "source": "TCP 443 RTT",
        },
        "localNodes": local_nodes,
        "sites": sites,
        "backups": backups,
        "nodes": [host_vitals_entry],
        "pveHosts": [host_vitals_entry],
        "storageVolumes": storage_volumes,
        "userResources": user_resources,
        "collector": {
            "load1": vitals["load1"],
            "load5": vitals["load5"],
            "load15": vitals["load15"],
            "memTotalMib": vitals["memTotalMib"],
            "memAvailMib": vitals["memAvailMib"],
            "diskUsedPct": vitals["diskUsedPct"],
            "tempC": vitals["tempC"],
        },
    }

    topo_file = env_str("TOPOLOGY_JSON_FILE")
    if topo_file and Path(topo_file).expanduser().is_file():
        try:
            payload["topologyConfig"] = json.loads(
                Path(topo_file).expanduser().read_text(encoding="utf-8")
            )
        except Exception:
            pass

    return payload


def resolve_install_paths():
    sys_name = platform.system().lower()
    is_root = hasattr(os, "geteuid") and os.geteuid() == 0
    if sys_name == "darwin" or not is_root:
        home = Path.home()
        return (
            home / ".local" / "bin" / "opl-private-probe.py",
            home / ".config" / "opl" / "private-probe.env",
        )
    return (
        ROOT_FS / "usr" / "local" / "bin" / "opl-private-probe.py",
        ROOT_FS / "etc" / "opl-private-probe.env",
    )


def handle_uninstall():
    bin_path, env_path = resolve_install_paths()
    sys_name = platform.system().lower()
    is_root = hasattr(os, "geteuid") and os.geteuid() == 0
    if sys_name == "darwin":
        plist_path = Path.home() / "Library" / "LaunchAgents" / "org.opl.status-private-probe.plist"
        uid = os.getuid() if hasattr(os, "getuid") else 501
        subprocess.run(["launchctl", "bootout", "gui/%d/org.opl.status-private-probe" % uid], stderr=subprocess.DEVNULL)
        safe_unlink(plist_path)
    elif is_root and shutil.which("systemctl"):
        sysd_dir = ROOT_FS / "etc" / "systemd" / "system"
        subprocess.run(["systemctl", "disable", "--now", "opl-private-probe.timer"], stderr=subprocess.DEVNULL)
        safe_unlink(sysd_dir / "opl-private-probe.timer")
        safe_unlink(sysd_dir / "opl-private-probe.service")
        subprocess.run(["systemctl", "daemon-reload"], stderr=subprocess.DEVNULL)
    else:
        user_sysd = Path.home() / ".config" / "systemd" / "user"
        subprocess.run(["systemctl", "--user", "disable", "--now", "opl-private-probe.timer"], stderr=subprocess.DEVNULL)
        safe_unlink(user_sysd / "opl-private-probe.timer")
        safe_unlink(user_sysd / "opl-private-probe.service")
        if shutil.which("crontab"):
            rc, out, _ = run_text_cmd(["crontab", "-l"])
            if rc == 0:
                kept = [ln for ln in out.splitlines() if "opl-private-probe.py" not in ln]
                run_text_cmd(["crontab", "-"], stdin_text="\n".join(kept) + ("\n" if kept else ""))
    safe_unlink(bin_path)
    safe_unlink(env_path)
    print("[opl-private-probe] Uninstalled scheduled probe and local config cleanly.")
    return 0


def parse_cli_flag(*flags):
    for flag in flags:
        if flag in sys.argv:
            idx = sys.argv.index(flag)
            if idx + 1 < len(sys.argv):
                return sys.argv[idx + 1].strip()
        for arg in sys.argv[1:]:
            if arg.startswith(flag + "="):
                return arg.split("=", 1)[1].strip()
    return ""


def handle_install():
    url_arg = parse_cli_flag("--url", "--endpoint").rstrip("/")
    token_arg = parse_cli_flag("--token")
    site_arg = parse_cli_flag("--site", "--site-name")
    display_arg = parse_cli_flag("--display-name")
    role_arg = parse_cli_flag("--role")
    disks_arg = parse_cli_flag("--disks")
    user_dirs_arg = parse_cli_flag("--user-dirs")
    nodes_arg = parse_cli_flag("--nodes")
    backups_arg = parse_cli_flag("--backups")
    if not url_arg or not token_arg:
        sys.stderr.write(
            "Usage: python3 private-probe.py --install --url <ORIGIN> --token <SPACE_TOKEN> "
            "[--site '课题组计算资源池'] [--display-name 'GPU-01'] [--role '训练节点'] [--disks '<PATH>=数据盘'] [--user-dirs '<PATH>=数据目录']\n"
        )
        return 2

    bin_path, env_path = resolve_install_paths()
    bin_path.parent.mkdir(parents=True, exist_ok=True)
    env_path.parent.mkdir(parents=True, exist_ok=True)

    src_script = Path(__file__).resolve()
    if src_script != bin_path.resolve():
        shutil.copyfile(str(src_script), str(bin_path))
    bin_path.chmod(0o755)

    existing = {}
    if env_path.is_file():
        for raw in env_path.read_text(encoding="utf-8", errors="replace").splitlines():
            ln = raw.strip()
            if ln and not ln.startswith("#") and "=" in ln:
                k, v = ln.split("=", 1)
                existing[k.strip()] = v.strip().strip('"').strip("'")

    host_short = socket.gethostname().split(".")[0] or "private-node"
    final_site = site_arg or existing.get("SPACE_SITE_NAME") or ("%s 监控空间" % host_short)
    final_display = display_arg or existing.get("HOST_DISPLAY_NAME", "")
    final_role = role_arg or existing.get("HOST_ROLE_LABEL", "")
    final_disks = disks_arg or existing.get("PROBE_DISKS", "")
    final_user_dirs = user_dirs_arg or existing.get("PROBE_USER_STORAGE_DIRS", "")
    final_nodes = nodes_arg or existing.get("PROBE_NODES", "")
    final_backups = backups_arg or existing.get("PROBE_BACKUPS", "")
    final_unifi = existing.get("UNIFI_API_KEY", "")

    env_content = "\n".join(
        [
            "# OPL Status Shared & Private Space Probe Configuration (0600)",
            'STATUS_INGEST_URL="%s"' % url_arg,
            'STATUS_TENANT_TOKEN="%s"' % token_arg,
            'SPACE_SITE_NAME="%s"' % final_site,
            "",
            "# 可选：自定义本机在大屏上显示的名称与角色",
            'HOST_DISPLAY_NAME="%s"' % final_display,
            'HOST_ROLE_LABEL="%s"' % final_role,
            "",
            "# 可选：挂载的数据盘或共享存储卷容量监控（逗号分隔：挂载路径=显示名，Linux 下留空也会自动发现大容量挂载盘）",
            'PROBE_DISKS="%s"' % final_disks,
            "",
            "# 可选：按用户统计存储空间占用的父目录（优先使用 ICFS/Ceph dir.rbytes 与 ZFS O(1) 属性，对网络盘与 >=20TiB 巨型池自动免除递归 du）",
            'PROBE_USER_STORAGE_DIRS="%s"' % final_user_dirs,
            "",
            "# 可选：局域网其他设备或 HTTP 推理服务（逗号分隔：名称=IP[:端口][@类别]）",
            'PROBE_NODES="%s"' % final_nodes,
            "",
            "# 可选：备份目录新鲜度检查（逗号分隔：备份名称=目录路径:最大小时数）",
            'PROBE_BACKUPS="%s"' % final_backups,
            "",
            "# 可选：UniFi Site Manager API Key",
            'UNIFI_API_KEY="%s"' % final_unifi,
            "",
        ]
    )
    env_path.write_text(env_content, encoding="utf-8")
    env_path.chmod(0o600)

    py_bin = sys.executable or shutil.which("python3") or "python3"
    sys_name = platform.system().lower()
    is_root = hasattr(os, "geteuid") and os.geteuid() == 0

    if sys_name == "darwin":
        plist_path = Path.home() / "Library" / "LaunchAgents" / "org.opl.status-private-probe.plist"
        plist_path.parent.mkdir(parents=True, exist_ok=True)
        log_file = Path(tempfile.gettempdir()) / "opl-private-probe.log"
        plist_xml = "\n".join(
            [
                '<?xml version="1.0" encoding="UTF-8"?>',
                '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
                '<plist version="1.0"><dict>',
                "  <key>Label</key><string>org.opl.status-private-probe</string>",
                "  <key>ProgramArguments</key><array>",
                "    <string>%s</string>" % py_bin,
                "    <string>%s</string>" % bin_path,
                "  </array>",
                "  <key>EnvironmentVariables</key><dict>",
                "    <key>PROBE_ENV_FILE</key><string>%s</string>" % env_path,
                "  </dict>",
                "  <key>StartInterval</key><integer>300</integer>",
                "  <key>RunAtLoad</key><true/>",
                "  <key>StandardOutPath</key><string>%s</string>" % log_file,
                "  <key>StandardErrorPath</key><string>%s</string>" % log_file,
                "</dict></plist>",
            ]
        )
        plist_path.write_text(plist_xml, encoding="utf-8")
        uid = os.getuid() if hasattr(os, "getuid") else 501
        subprocess.run(["launchctl", "bootout", "gui/%d/org.opl.status-private-probe" % uid], stderr=subprocess.DEVNULL)
        subprocess.run(["launchctl", "bootstrap", "gui/%d" % uid, str(plist_path)], check=False)
        sched_msg = "macOS LaunchAgent (every 5m): %s" % plist_path
    elif is_root and shutil.which("systemctl"):
        sysd_dir = ROOT_FS / "etc" / "systemd" / "system"
        (sysd_dir / "opl-private-probe.service").write_text(
            "[Unit]\nDescription=OPL Status Private Space Probe\nAfter=network-online.target\n\n[Service]\nType=oneshot\nEnvironment=PROBE_ENV_FILE=%s\nExecStart=%s %s\n"
            % (env_path, py_bin, bin_path),
            encoding="utf-8",
        )
        (sysd_dir / "opl-private-probe.timer").write_text(
            "[Unit]\nDescription=Run OPL Status Private Space Probe every 5m\n\n[Timer]\nOnBootSec=45s\nOnUnitActiveSec=5min\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n",
            encoding="utf-8",
        )
        subprocess.run(["systemctl", "daemon-reload"], check=False)
        subprocess.run(["systemctl", "enable", "--now", "opl-private-probe.timer"], check=False)
        sched_msg = "systemd timer opl-private-probe.timer (every 5m)"
    elif shutil.which("systemctl") and subprocess.run(["systemctl", "--user", "status"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0:
        user_sysd = Path.home() / ".config" / "systemd" / "user"
        user_sysd.mkdir(parents=True, exist_ok=True)
        (user_sysd / "opl-private-probe.service").write_text(
            "[Unit]\nDescription=OPL Status Private Space Probe (User)\n\n[Service]\nType=oneshot\nEnvironment=PROBE_ENV_FILE=%s\nExecStart=%s %s\n"
            % (env_path, py_bin, bin_path),
            encoding="utf-8",
        )
        (user_sysd / "opl-private-probe.timer").write_text(
            "[Unit]\nDescription=Run OPL Status Private Space Probe every 5m (User)\n\n[Timer]\nOnBootSec=45s\nOnUnitActiveSec=5min\nPersistent=true\n\n[Install]\nWantedBy=timers.target\n",
            encoding="utf-8",
        )
        subprocess.run(["systemctl", "--user", "daemon-reload"], check=False)
        subprocess.run(["systemctl", "--user", "enable", "--now", "opl-private-probe.timer"], check=False)
        sched_msg = "user systemd timer opl-private-probe.timer (every 5m)"
    elif shutil.which("crontab"):
        rc, out, _ = run_text_cmd(["crontab", "-l"])
        kept = [ln for ln in (out.splitlines() if rc == 0 else []) if "opl-private-probe.py" not in ln]
        kept.append('*/5 * * * * PROBE_ENV_FILE="%s" "%s" "%s"' % (env_path, py_bin, bin_path))
        run_text_cmd(["crontab", "-"], stdin_text="\n".join(kept) + "\n")
        sched_msg = "user crontab schedule (every 5m)"
    else:
        sched_msg = "probe script installed at %s" % bin_path

    os.environ["PROBE_ENV_FILE"] = str(env_path)
    print("[opl-private-probe] Installed (%s). Config: %s" % (sched_msg, env_path))
    return run_default_push()


def main():
    if "--uninstall" in sys.argv:
        return handle_uninstall()
    if "--install" in sys.argv:
        return handle_install()
    return run_default_push()


def run_default_push():
    candidates = [
        env_str("PROBE_ENV_FILE"),
        str(Path.home() / ".config" / "opl" / "private-probe.env"),
        str(ROOT_FS / "etc" / "opl-private-probe.env"),
    ]
    for candidate in candidates:
        if candidate:
            load_env_file(candidate)

    dry_run = "--dry-run" in sys.argv
    payload = build_payload()
    if dry_run:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 0

    base_url = (env_str("STATUS_INGEST_URL") or env_str("STATUS_BASE_URL")).rstrip("/")
    token = env_str("STATUS_TENANT_TOKEN")
    if not base_url or not token:
        sys.stderr.write(
            "Missing STATUS_INGEST_URL or STATUS_TENANT_TOKEN. Configure private-probe.env or pass --dry-run.\n"
        )
        return 2

    ingest_url = (
        base_url
        if base_url.endswith("/api/ingest/home-infra")
        else ("%s/api/ingest/home-infra" % base_url)
    )
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        ingest_url,
        data=body,
        method="POST",
        headers={
            "Authorization": "Bearer %s" % token,
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": "opl-status-private-probe/1.3",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            resp_text = resp.read().decode("utf-8", errors="replace")
            print("[opl-private-probe] HTTP %d: %s" % (resp.status, resp_text))
            return 0 if 200 <= resp.status < 300 else 1
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        sys.stderr.write("[opl-private-probe] HTTP %d: %s\n" % (e.code, err_body))
        return 1
    except Exception as e:
        sys.stderr.write("[opl-private-probe] push failed: %s\n" % e)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
