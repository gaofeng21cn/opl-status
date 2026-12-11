#!/usr/bin/env python3
"""OPL Status Universal Zero-Dependency Shared & Private Space Telemetry Probe (v1.2).

Runs on Linux (GPU/NPU/PPU servers, WSL2, Proxmox VE), macOS (Apple Silicon & Intel),
and NAS appliances using only the Python 3.9+ standard library. Collects:
  1. Host CPU cores, load, RAM, and structured storage volumes (with shared NFS/SMB dedup keys)
  2. Heterogeneous AI accelerators: NVIDIA CUDA (nvidia-smi), T-Head/Alibaba PPU (ppu-smi),
     Huawei Ascend NPU (npu-smi), Hygon DCU / AMD ROCm (hy-smi / rocm-smi), Apple Silicon GPU
  3. Per-User Compute & Storage Attribution: maps active processes, AI accelerator PIDs/VRAM,
     and cached user directory disk usage to each user account for lab cluster governance.
"""

from __future__ import annotations

import datetime as dt
import json
import os
import platform
import pwd
import re
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

ROOT_FS = Path(os.sep)
NETWORK_FSTYPES = {"nfs", "nfs4", "cifs", "smb", "smbfs", "ceph", "lustre", "beegfs", "glusterfs"}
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
}


def env_str(key: str, default: str = "") -> str:
    return os.environ.get(key, default).strip()


def load_env_file(path_str: str) -> None:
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


def slugify(text: str) -> str:
    s = re.sub(r"[^a-zA-Z0-9_-]+", "-", text.strip().lower()).strip("-")
    return s or f"node-{abs(hash(text)) % 10000}"


def detect_primary_lan_ip() -> str:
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


def detect_default_gateway() -> str | None:
    sys_name = platform.system().lower()
    try:
        if sys_name == "linux":
            out = subprocess.check_output(
                ["ip", "route", "show", "default"],
                text=True,
                stderr=subprocess.DEVNULL,
                timeout=2,
            )
            m = re.search(r"\bvia\s+(\d+\.\d+\.\d+\.\d+)\b", out)
            if m:
                return m.group(1)
        elif sys_name == "darwin":
            out = subprocess.check_output(
                ["route", "-n", "get", "default"],
                text=True,
                stderr=subprocess.DEVNULL,
                timeout=2,
            )
            m = re.search(r"gateway:\s+(\d+\.\d+\.\d+\.\d+)", out)
            if m:
                return m.group(1)
    except Exception:
        pass
    return None


def tcp_rtt_ms(host: str, port: int, timeout: float = 2.0) -> float | None:
    t0 = time.perf_counter()
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return round((time.perf_counter() - t0) * 1000.0, 1)
    except OSError:
        return None


def ping_or_tcp_ms(host: str, ports: tuple[int, ...] = (443, 80, 22, 53)) -> float | None:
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
        out = subprocess.check_output(cmd, text=True, stderr=subprocess.DEVNULL, timeout=2.5)
        m = re.search(r"time[=<]([\d.]+)\s*ms", out)
        if m:
            return round(float(m.group(1)), 1)
    except Exception:
        pass
    return None


def http_probe(url: str, timeout: float = 3.5) -> tuple[bool, float | None, str]:
    t0 = time.perf_counter()
    ctx = ssl.create_default_context()
    if env_str("PROBE_INSECURE_TLS") in ("1", "true", "yes"):
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
    req = urllib.request.Request(url, headers={"User-Agent": "opl-status-private-probe/1.2"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            ms = round((time.perf_counter() - t0) * 1000.0, 1)
            ok = 200 <= resp.status < 400
            return ok, ms, f"HTTP {resp.status}"
    except urllib.error.HTTPError as e:
        ms = round((time.perf_counter() - t0) * 1000.0, 1)
        ok = e.code in (401, 403)
        return ok, ms, f"HTTP {e.code}"
    except Exception as e:
        return False, None, str(e)[:60]


def parse_opt_float(val: str) -> float | None:
    cleaned = val.strip()
    if not cleaned or cleaned.lower() in ("n/a", "[not supported]", "none", "null", "-"):
        return None
    try:
        return round(float(cleaned), 1)
    except ValueError:
        return None


def build_human_users_map() -> tuple[set[str], dict[str, Path]]:
    """Return (human_usernames, home_dirs_by_user) from local NSS / passwd."""
    sys_name = platform.system().lower()
    min_uid = 501 if sys_name == "darwin" else 1000
    humans: set[str] = set()
    homes: dict[str, Path] = {}
    try:
        for entry in pwd.getpwall():
            uname = entry.pw_name.strip()
            if not uname or uname.startswith("_") or uname in IGNORED_SYSTEM_USERS:
                continue
            if entry.pw_uid >= min_uid and entry.pw_uid < 65000:
                humans.add(uname)
                if entry.pw_dir:
                    homes[uname] = Path(entry.pw_dir)
    except Exception:
        pass
    cur_user = os.environ.get("USER") or os.environ.get("LOGNAME") or ""
    if cur_user and cur_user not in IGNORED_SYSTEM_USERS and not cur_user.startswith("_"):
        humans.add(cur_user)
        homes.setdefault(cur_user, Path.home())
    return humans, homes


def lookup_pid_owner(pid: int, pid_to_user: dict[int, str]) -> str:
    if pid in pid_to_user:
        return pid_to_user[pid]
    if platform.system().lower() == "linux":
        try:
            st = (ROOT_FS / "proc" / str(pid)).stat()
            return pwd.getpwuid(st.st_uid).pw_name
        except Exception:
            pass
    return "unknown"


def collect_process_table(human_users: set[str]) -> tuple[dict[int, str], dict[str, dict[str, Any]]]:
    """Return (pid_to_user, per_user_cpu_mem_stats)."""
    sys_name = platform.system().lower()
    ps_cmd = (
        ["ps", "-axo", "user:32,pid,pcpu,rss,comm"]
        if sys_name == "linux"
        else ["ps", "-axo", "user,pid,pcpu,rss,comm"]
    )
    pid_to_user: dict[int, str] = {}
    user_stats: dict[str, dict[str, Any]] = {}
    include_sys = env_str("PROBE_INCLUDE_SYSTEM_USERS") in ("1", "true", "yes")

    try:
        out = subprocess.check_output(ps_cmd, text=True, stderr=subprocess.DEVNULL, timeout=3.5)
    except Exception:
        return pid_to_user, user_stats

    for idx, raw_ln in enumerate(out.splitlines()):
        if idx == 0:
            continue
        parts = raw_ln.strip().split(None, 4)
        if len(parts) < 5:
            continue
        uname, pid_s, pcpu_s, rss_s, comm_raw = parts
        try:
            pid = int(pid_s)
            pcpu = max(0.0, float(pcpu_s))
            rss_kib = max(0, int(rss_s))
        except ValueError:
            continue

        pid_to_user[pid] = uname
        is_human = (
            uname in human_users
            or include_sys
            or (not human_users and uname != "root" and not uname.startswith("_") and uname not in IGNORED_SYSTEM_USERS)
        )
        # Keep root in standby only if it burns heavy compute (>= 50% CPU) or holds AI cards (merged later)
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

    return pid_to_user, user_stats


def find_smi_binary(names: tuple[str, ...]) -> str | None:
    for name in names:
        found = shutil.which(name)
        if found:
            return found
    wsl_smi = ROOT_FS / "usr" / "lib" / "wsl" / "lib" / "nvidia-smi"
    if "nvidia-smi" in names and wsl_smi.is_file():
        return str(wsl_smi)
    return None


def read_ai_accelerators(
    mem_total_mib: float,
    mem_avail_mib: float,
    pid_to_user: dict[int, str],
) -> tuple[list[dict[str, Any]], dict[str, dict[str, Any]]]:
    """Return (gpus_list, per_user_ai_usage={user: {'cards': set[int], 'vramMib': float, 'procs': int}})."""
    user_ai: dict[str, dict[str, Any]] = {}
    if env_str("PROBE_DISABLE_GPU") in ("1", "true", "yes"):
        return [], user_ai

    # 1. NVIDIA CUDA (nvidia-smi) or Alibaba/T-Head PPU (ppu-smi, CLI-compatible)
    smi_bin = find_smi_binary(("nvidia-smi", "ppu-smi"))
    if smi_bin:
        vendor = "ppu" if Path(smi_bin).name.startswith("ppu") else "nvidia"
        try:
            gpu_out = subprocess.check_output(
                [
                    smi_bin,
                    "--query-gpu=index,uuid,name,utilization.gpu,memory.used,memory.total,temperature.gpu,power.draw",
                    "--format=csv,noheader,nounits",
                ],
                text=True,
                stderr=subprocess.DEVNULL,
                timeout=3.0,
            )
            uuid_to_idx: dict[str, int] = {}
            gpus: list[dict[str, Any]] = []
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

            per_gpu_user_mib: dict[int, dict[str, float]] = {}
            per_gpu_procs: dict[int, int] = {}
            try:
                proc_out = subprocess.check_output(
                    [
                        smi_bin,
                        "--query-compute-apps=gpu_uuid,pid,used_gpu_memory",
                        "--format=csv,noheader,nounits",
                    ],
                    text=True,
                    stderr=subprocess.DEVNULL,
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

            for g in gpus:
                g_idx = g["index"]
                g.pop("_uuid", None)
                g["activeProcs"] = per_gpu_procs.get(g_idx, 0)
                owners_map = per_gpu_user_mib.get(g_idx, {})
                if owners_map:
                    sorted_owners = sorted(owners_map.items(), key=lambda kv: kv[1], reverse=True)
                    g["owners"] = [
                        f"{u} ({m / 1024.0:.1f}G)" if m >= 100 else u
                        for u, m in sorted_owners[:4]
                    ]
                else:
                    g.pop("owners", None)
            if gpus:
                return gpus, user_ai
        except Exception:
            pass

    # 2. Huawei Ascend NPU (npu-smi info)
    npu_bin = shutil.which("npu-smi")
    if npu_bin:
        try:
            npu_out = subprocess.check_output(
                [npu_bin, "info"],
                text=True,
                stderr=subprocess.DEVNULL,
                timeout=3.5,
            )
            gpus = []
            lines = npu_out.splitlines()
            idx_counter = 0
            i = 0
            while i < len(lines):
                ln = lines[i]
                m_top = re.match(r"^\|\s*(\d+)\s+([A-Za-z0-9_-]+)\s+\|\s*OK\s*\|", ln)
                if m_top and i + 1 < len(lines):
                    npu_id = int(m_top.group(1))
                    npu_name = f"Ascend {m_top.group(2)}"
                    ln2 = lines[i + 1]
                    m_mem = re.findall(r"(\d+)\s*/\s*(\d+)", ln2)
                    v_used, v_tot = (float(m_mem[-1][0]), float(m_mem[-1][1])) if m_mem else (0.0, 0.0)
                    m_util = re.search(r"\|\s*(\d+)\s+(\d+)\s*\/\s*\d+", ln2)
                    ai_util = float(m_util.group(1)) if m_util else None
                    gpus.append(
                        {
                            "index": idx_counter,
                            "_npu_id": npu_id,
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
                    ua = user_ai.setdefault(uname, {"cards": set(), "vramMib": 0.0, "procs": 0})
                    ua["cards"].add(npu_id)
                    ua["vramMib"] += mem_mb
                    ua["procs"] += 1
                i += 1
            for g in gpus:
                g.pop("_npu_id", None)
            if gpus:
                return gpus, user_ai
        except Exception:
            pass

    # 3. Hygon DCU / AMD ROCm (hy-smi / rocm-smi)
    rocm_bin = find_smi_binary(("hy-smi", "rocm-smi"))
    if rocm_bin:
        try:
            rocm_out = subprocess.check_output(
                [rocm_bin, "--showproductname", "--showuse", "--showmeminfo", "vram", "--showtemp", "--json"],
                text=True,
                stderr=subprocess.DEVNULL,
                timeout=3.0,
            )
            rocm_json = json.loads(rocm_out)
            gpus = []
            for idx, (card_key, card_val) in enumerate(sorted(rocm_json.items())):
                if not card_key.startswith("card") or not isinstance(card_val, dict):
                    continue
                name = str(card_val.get("Card series") or card_val.get("Card model") or f"ROCm GPU {idx}")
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

    # 4. Apple Silicon Unified Memory GPU
    if (
        platform.system().lower() == "darwin"
        and platform.machine().lower() in ("arm64", "aarch64")
        and env_str("REPORT_APPLE_GPU", "1") not in ("0", "false", "no")
    ):
        try:
            chip = subprocess.check_output(
                ["sysctl", "-n", "machdep.cpu.brand_string"],
                text=True,
                stderr=subprocess.DEVNULL,
                timeout=1.5,
            ).strip()
            gpu_cores: int | None = None
            try:
                ioreg_out = subprocess.check_output(
                    ["ioreg", "-r", "-d", "1", "-c", "IOAccelerator"],
                    text=True,
                    stderr=subprocess.DEVNULL,
                    timeout=2.0,
                )
                m_cores = re.search(r'"gpu-core-count"\s*=\s*(\d+)', ioreg_out)
                if m_cores:
                    gpu_cores = int(m_cores.group(1))
            except Exception:
                pass
            label = f"{chip} ({gpu_cores}-core GPU)" if gpu_cores else f"{chip} Unified GPU"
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


def read_mount_table() -> dict[str, tuple[str, str]]:
    """Return {mountpoint: (device_source, fstype)} on Linux / macOS."""
    mounts: dict[str, tuple[str, str]] = {}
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


def resolve_shared_key_for_path(target: Path, mount_table: dict[str, tuple[str, str]]) -> str | None:
    if not mount_table:
        return None
    resolved = str(target.resolve())
    best_mp = ""
    best_entry: tuple[str, str] | None = None
    for mp, entry in mount_table.items():
        if resolved == mp or (mp != os.sep and resolved.startswith(mp + os.sep)):
            if len(mp) > len(best_mp):
                best_mp = mp
                best_entry = entry
    if best_entry and best_entry[1] in NETWORK_FSTYPES:
        return f"{best_entry[1]}:{best_entry[0]}"
    return None


def collect_storage_volumes(
    hostname: str,
    disks_spec: str,
    mount_table: dict[str, tuple[str, str]],
) -> tuple[list[dict[str, Any]], dict[str, str], bool]:
    """Return (storageVolumes, extra_metrics_dict, any_degraded)."""
    volumes: list[dict[str, Any]] = []
    extra_metrics: dict[str, str] = {}
    any_degraded = False
    seen_devs: set[int] = set()
    seen_shared: set[str] = set()

    candidates: list[tuple[str, str, bool]] = [(os.sep, "系统根盘", True)]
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
        # Auto-discover distinct large data/home volumes on Linux servers
        for mp, (src, fstype) in sorted(mount_table.items()):
            if mp == os.sep or mp.startswith(("/boot", "/snap", "/run", "/sys", "/proc", "/dev", "/var/lib/docker")):
                continue
            if fstype in NETWORK_FSTYPES or fstype in LOCAL_DATA_FSTYPES:
                candidates.append((mp, Path(mp).name or mp, False))

    for mount_str, label, explicit in candidates:
        p = Path(mount_str).expanduser()
        if not p.exists():
            if explicit and mount_str != os.sep:
                extra_metrics[f"存储 · {label}"] = f"未挂载 ({mount_str})"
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
            du = shutil.disk_usage(p)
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
            vol_entry: dict[str, Any] = {
                "id": f"vol-{slugify(hostname)}-{slugify(label)}"[:48],
                "mount": mount_str,
                "label": label,
                "usedGib": used_gib,
                "totalGib": total_gib,
                "usedPct": pct,
                "hostName": hostname,
            }
            if shared_key:
                vol_entry["sharedKey"] = shared_key
            volumes.append(vol_entry)
            if mount_str != os.sep:
                extra_metrics[f"存储 · {label}"] = f"{used_gib} / {total_gib} GiB ({pct}%)"
        except OSError:
            if explicit and mount_str != os.sep:
                extra_metrics[f"存储 · {label}"] = "读取失败"
                any_degraded = True

    return volumes, extra_metrics, any_degraded


def collect_user_storage_cached(
    human_users: set[str],
    homes_by_user: dict[str, Path],
    mount_table: dict[str, tuple[str, str]],
) -> dict[str, list[dict[str, Any]]]:
    """Scan per-user storage directories with a 30-min local file cache so IO stays near zero."""
    if env_str("PROBE_DISABLE_USER_STORAGE") in ("1", "true", "yes"):
        return {}
    sys_name = platform.system().lower()
    user_dirs_spec = env_str("PROBE_USER_STORAGE_DIRS")
    # On personal single-user macOS without PROBE_USER_STORAGE_DIRS, skip slow ~/Library du scan by default
    if sys_name == "darwin" and not user_dirs_spec:
        return {}

    try:
        ttl_sec = max(60, int(env_str("PROBE_STORAGE_SCAN_TTL_SEC", "1800")))
    except ValueError:
        ttl_sec = 1800

    cache_path = Path(tempfile.gettempdir()) / f"opl-probe-user-storage-{os.getuid() if hasattr(os, 'getuid') else 0}.json"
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

    roots_to_scan: list[tuple[Path, str]] = []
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
        # Auto-detect common parent dir of human home directories on Linux servers
        parent_counts: dict[Path, int] = {}
        for u, hp in homes_by_user.items():
            if u in human_users and hp.parent.is_dir() and str(hp.parent) != os.sep:
                parent_counts[hp.parent] = parent_counts.get(hp.parent, 0) + 1
        for parent_dir in sorted(parent_counts, key=lambda k: parent_counts[k], reverse=True)[:2]:
            roots_to_scan.append((parent_dir, "主目录"))

    per_user: dict[str, list[dict[str, Any]]] = {}
    du_bin = shutil.which("du")
    if not du_bin:
        return per_user

    for root_dir, root_label in roots_to_scan:
        if not root_dir.is_dir():
            continue
        shared_key = resolve_shared_key_for_path(root_dir, mount_table)
        subdirs: list[Path] = []
        try:
            for child in root_dir.iterdir():
                if child.name.startswith(".") or not child.is_dir():
                    continue
                if not user_dirs_spec and human_users and child.name not in human_users:
                    continue
                subdirs.append(child)
        except OSError:
            continue
        if not subdirs:
            continue

        try:
            proc = subprocess.run(
                [du_bin, "-sk", *[str(d) for d in subdirs[:64]]],
                capture_output=True,
                text=True,
                timeout=12.0,
                check=False,
            )
            for ln in (proc.stdout or "").splitlines():
                parts = ln.strip().split(None, 1)
                if len(parts) != 2 or not parts[0].isdigit():
                    continue
                kib = int(parts[0])
                gib = round(kib / (1024.0 * 1024.0), 2)
                if gib < 0.05:
                    continue
                uname = Path(parts[1].strip()).name
                item_rec: dict[str, Any] = {
                    "label": root_label,
                    "usedGib": gib,
                }
                if shared_key:
                    item_rec["sharedKey"] = f"{shared_key}:{uname}:{root_label}"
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


def build_user_resources_list(
    hostname: str,
    user_proc_stats: dict[str, dict[str, Any]],
    user_ai_stats: dict[str, dict[str, Any]],
    user_storage_map: dict[str, list[dict[str, Any]]],
) -> list[dict[str, Any]]:
    all_users = set(user_proc_stats.keys()) | set(user_ai_stats.keys()) | set(user_storage_map.keys())
    rows: list[dict[str, Any]] = []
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

        # Filter idle accounts that have zero AI, near-zero CPU/RAM, and zero measured storage
        if ai_cards == 0 and ai_vram_gib == 0 and cpu_cores < 0.05 and mem_gib < 0.2 and not storage_gib:
            continue

        display_user = "root (容器/系统)" if uname == "root" else uname
        entry: dict[str, Any] = {
            "user": display_user,
            "cpuCoresUsed": cpu_cores,
            "cpuPct": cpu_pct,
            "memUsedGib": mem_gib,
            "aiCardCount": ai_cards,
            "aiVramUsedGib": ai_vram_gib,
            "storageUsedGib": storage_gib,
            "procCount": proc_cnt,
            "activeHosts": [hostname],
        }
        if s_items:
            entry["storageBreakdown"] = s_items
        top_cmd = str(p.get("topCommand") or "")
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
    return rows[:50]


def read_host_vitals() -> dict[str, Any]:
    try:
        load1, load5, load15 = os.getloadavg()
    except OSError:
        load1 = load5 = load15 = 0.0

    cpu_count = max(1, os.cpu_count() or 1)
    cpu_pct = round(min(100.0, (load1 / cpu_count) * 100.0), 1)
    mem_total_mib = 0.0
    mem_avail_mib = 0.0
    temp_c: float | None = None
    uptime_sec: int | None = None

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
                    if 15_000 <= val <= 115_000:
                        temp_c = round(val / 1000.0, 1)
                        break
                except Exception:
                    continue
    elif sys_name == "darwin":
        try:
            hw_mem = subprocess.check_output(
                ["sysctl", "-n", "hw.memsize"], text=True, timeout=2
            ).strip()
            mem_total_mib = round(int(hw_mem) / (1024.0 * 1024.0), 1)
            vm_out = subprocess.check_output(["vm_stat"], text=True, timeout=2)
            ps_m = re.search(r"page size of (\d+) bytes", vm_out)
            page_size = int(ps_m.group(1)) if ps_m else 16384
            free_pages = 0
            for key in ("Pages free", "Pages inactive", "Pages speculative"):
                m = re.search(rf"{key}:\s+(\d+)\.", vm_out)
                if m:
                    free_pages += int(m.group(1))
            mem_avail_mib = round(min(mem_total_mib, (free_pages * page_size) / (1024.0 * 1024.0)), 1)
        except Exception:
            pass
        try:
            bt = subprocess.check_output(
                ["sysctl", "-n", "kern.boottime"], text=True, timeout=2
            )
            m = re.search(r"sec\s*=\s*(\d+)", bt)
            if m:
                uptime_sec = max(0, int(time.time()) - int(m.group(1)))
        except Exception:
            pass

    try:
        du = shutil.disk_usage(os.sep)
        disk_used_pct = round((du.used / du.total) * 100.0, 1) if du.total > 0 else 0.0
    except OSError:
        disk_used_pct = 0.0

    human_users, homes_by_user = build_human_users_map()
    pid_to_user, user_proc_stats = collect_process_table(human_users)
    gpus, user_ai_stats = read_ai_accelerators(mem_total_mib, mem_avail_mib, pid_to_user)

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


def summarize_gpus_headline(gpus: list[dict[str, Any]]) -> tuple[str, dict[str, str]]:
    if not gpus:
        return "", {}
    metrics: dict[str, str] = {}
    if len(gpus) == 1 and gpus[0].get("vendor") == "apple":
        g = gpus[0]
        v_used = g.get("vramUsedMib")
        v_tot = g.get("vramTotalMib")
        if isinstance(v_used, (int, float)) and isinstance(v_tot, (int, float)) and v_tot > 0:
            pct = round((v_used / v_tot) * 100.0, 1)
            metrics["统一内存 GPU"] = f"{g['name']} · {round(v_used / 1024.0, 1)} / {round(v_tot / 1024.0, 1)} GiB ({pct}%)"
        else:
            metrics["统一内存 GPU"] = str(g["name"])
        return str(g["name"]), metrics

    idle_cards = 0
    total_vram_used = 0.0
    total_vram_cap = 0.0
    first_name = str(gpus[0].get("name") or "AI 卡")
    same_model = all(str(g.get("name")) == first_name for g in gpus)
    model_summary = f"{len(gpus)}× {first_name}" if (len(gpus) > 1 and same_model) else (
        first_name if len(gpus) == 1 else f"{len(gpus)}× AI 加速卡"
    )

    for g in gpus:
        u = g.get("utilPct")
        vu = g.get("vramUsedMib")
        vt = g.get("vramTotalMib")
        vpct = (float(vu) / float(vt) * 100.0) if isinstance(vu, (int, float)) and isinstance(vt, (int, float)) and vt > 0 else 0.0
        if (u is None or float(u) < 15.0) and vpct < 20.0:
            idle_cards += 1
        if isinstance(vu, (int, float)) and isinstance(vt, (int, float)) and vt > 0:
            total_vram_used += float(vu)
            total_vram_cap += float(vt)
        bits = [str(g.get("name") or "GPU")]
        if isinstance(u, (int, float)):
            bits.append(f"算力 {u:.0f}%")
        if isinstance(vu, (int, float)) and isinstance(vt, (int, float)) and vt > 0:
            bits.append(f"显存 {vu / 1024.0:.1f}/{vt / 1024.0:.1f} GiB")
        if isinstance(g.get("tempC"), (int, float)):
            bits.append(f"{float(g['tempC']):.0f}°C")
        owners = g.get("owners")
        if isinstance(owners, list) and owners:
            bits.append("占用: " + ", ".join(str(o) for o in owners))
        metrics[f"AI 卡 #{g.get('index', 0)}"] = " · ".join(bits)

    vram_str = (
        f"显存 {total_vram_used / 1024.0:.1f}/{total_vram_cap / 1024.0:.1f} GiB"
        if total_vram_cap > 0
        else ""
    )
    headline = f"{model_summary} (空闲 {idle_cards}/{len(gpus)}{f' · {vram_str}' if vram_str else ''})"
    return headline, metrics


VALID_CATEGORIES = {"gateway", "router", "pve", "nas", "service", "power", "compute"}


def parse_custom_nodes(spec: str) -> list[dict[str, Any]]:
    nodes: list[dict[str, Any]] = []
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

        node_id = f"custom-{slugify(name)}"[:48]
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
                detail = f"TCP :{port} 在线" if ok else f"TCP :{port} 不可达"
            else:
                ip_label = target_spec.strip()
                ms = ping_or_tcp_ms(ip_label)
                ok = ms is not None
                detail = "网络可达" if ok else "探活超时"

        nodes.append(
            {
                "id": node_id,
                "name": name,
                "category": category if category in VALID_CATEGORIES - {"compute"} else "service",
                "ip": ip_label,
                "ok": ok,
                "state": "operational" if ok else "outage",
                "latencyMs": ms,
                "summary": f"{detail}{f' · {ms}ms' if ms is not None else ''}",
                "metrics": {
                    "探测目标": target_spec,
                    "状态": detail,
                },
            }
        )
    return nodes


def parse_backup_dirs(spec: str) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []
    if not spec:
        return results
    now_ts = time.time()
    for idx, raw_item in enumerate(spec.split(",")):
        item = raw_item.strip()
        if not item:
            continue
        name, rhs = item.split("=", 1) if "=" in item else (Path(item).name or f"Backup {idx + 1}", item)
        max_hours = 26.0
        if ":" in rhs:
            maybe_path, maybe_hrs = rhs.rsplit(":", 1)
            try:
                max_hours = float(maybe_hrs)
                rhs = maybe_path
            except ValueError:
                pass
        target_path = Path(rhs.strip()).expanduser()
        b_id = f"backup-{idx + 1}-{slugify(name)}"[:48]
        if not target_path.exists():
            results.append(
                {
                    "id": b_id,
                    "name": name.strip(),
                    "ok": False,
                    "detail": f"路径不存在或未挂载：{target_path}",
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
            results.append(
                {
                    "id": b_id,
                    "name": name.strip(),
                    "ok": False,
                    "detail": f"读取失败：{e}",
                }
            )
            continue

        if latest_mtime <= 0:
            results.append(
                {
                    "id": b_id,
                    "name": name.strip(),
                    "ok": False,
                    "detail": f"目录为空：{target_path}",
                }
            )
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
                "detail": f"最近更新 {age_hours}h 前（阈值 {max_hours:g}h）",
            }
        )
    return results


def fetch_unifi_sites(api_key: str) -> list[dict[str, Any]]:
    if not api_key:
        return []
    headers = {"X-API-KEY": api_key, "Accept": "application/json", "User-Agent": "opl-private-probe/1.2"}
    try:
        req_h = urllib.request.Request("https://api.ui.com/v1/hosts", headers=headers)
        with urllib.request.urlopen(req_h, timeout=8) as r:
            hosts_data = json.loads(r.read().decode("utf-8")).get("data", [])
        req_d = urllib.request.Request("https://api.ui.com/v1/devices", headers=headers)
        with urllib.request.urlopen(req_d, timeout=8) as r:
            devs_data = json.loads(r.read().decode("utf-8")).get("data", [])
    except Exception:
        return []

    devs_by_host: dict[str, list[dict[str, Any]]] = {}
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

    sites: list[dict[str, Any]] = []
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


def build_payload() -> dict[str, Any]:
    now_iso = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    hostname = env_str("COLLECTOR_HOST") or socket.gethostname().split(".")[0] or "private-node"
    display_name = env_str("HOST_DISPLAY_NAME") or hostname
    role_label = env_str("HOST_ROLE_LABEL") or "算力与采集节点"
    site_name = env_str("SPACE_SITE_NAME") or f"{hostname} 监控空间"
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

    local_nodes: list[dict[str, Any]] = []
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
                "summary": f"默认路由网关 {gw_ip}" + (f" · {gw_rtt}ms" if gw_rtt is not None else ""),
                "metrics": {
                    "网关地址": gw_ip,
                    "外网 RTT": f"{wan_rtt}ms" if wan_rtt is not None else "探测中",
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
    host_node_id = f"host-{slugify(hostname)}"[:48]
    base_summary = f"CPU {vitals['cpuPct']}% · 内存 {mem_pct}% · 磁盘 {vitals['diskUsedPct']}%"
    full_summary = f"{gpu_headline} · {base_summary}" if gpu_headline else base_summary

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
            "metrics": {
                "节点角色": role_label,
                "操作系统": f"{platform.system()} {platform.machine()} ({vitals['cpuCount']} 核)",
                **gpu_metrics,
                "CPU 负载": f"{vitals['load1']} / {vitals['load5']} / {vitals['load15']} ({vitals['cpuPct']}%)",
                "内存": f"{round(mem_used)} / {round(vitals['memTotalMib'])} MiB ({mem_pct}%)"
                if vitals["memTotalMib"] > 0
                else "N/A",
                "根磁盘": f"{vitals['diskUsedPct']}%",
                **extra_disk_metrics,
                **({"最高温度": f"{vitals['tempC']}°C"} if vitals["tempC"] is not None else {}),
            },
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
                "model": f"{platform.system()} {platform.machine()}",
                "connected": True,
                "state": "operational" if nodes_online == len(local_nodes) else "degraded",
                "deviceTotal": len(local_nodes),
                "deviceOnline": nodes_online,
                "wanSummary": f"本机 {lan_ip}" + (f" · 外网 {wan_rtt}ms" if wan_rtt is not None else ""),
                "coreDevices": [],
                "devices": [],
            }
        ]

    host_vitals_entry: dict[str, Any] = {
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

    payload: dict[str, Any] = {
        "collectorHost": hostname,
        "collectedAt": now_iso,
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


def resolve_install_paths() -> tuple[Path, Path]:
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


def handle_uninstall() -> int:
    bin_path, env_path = resolve_install_paths()
    sys_name = platform.system().lower()
    is_root = hasattr(os, "geteuid") and os.geteuid() == 0
    if sys_name == "darwin":
        plist_path = Path.home() / "Library" / "LaunchAgents" / "org.opl.status-private-probe.plist"
        uid = os.getuid() if hasattr(os, "getuid") else 501
        subprocess.run(["launchctl", "bootout", f"gui/{uid}/org.opl.status-private-probe"], stderr=subprocess.DEVNULL)
        plist_path.unlink(missing_ok=True)
    elif is_root and shutil.which("systemctl"):
        sysd_dir = ROOT_FS / "etc" / "systemd" / "system"
        subprocess.run(["systemctl", "disable", "--now", "opl-private-probe.timer"], stderr=subprocess.DEVNULL)
        (sysd_dir / "opl-private-probe.timer").unlink(missing_ok=True)
        (sysd_dir / "opl-private-probe.service").unlink(missing_ok=True)
        subprocess.run(["systemctl", "daemon-reload"], stderr=subprocess.DEVNULL)
    else:
        user_sysd = Path.home() / ".config" / "systemd" / "user"
        subprocess.run(["systemctl", "--user", "disable", "--now", "opl-private-probe.timer"], stderr=subprocess.DEVNULL)
        (user_sysd / "opl-private-probe.timer").unlink(missing_ok=True)
        (user_sysd / "opl-private-probe.service").unlink(missing_ok=True)
        if shutil.which("crontab"):
            cur = subprocess.run(["crontab", "-l"], capture_output=True, text=True)
            if cur.returncode == 0:
                kept = [ln for ln in cur.stdout.splitlines() if "opl-private-probe.py" not in ln]
                subprocess.run(["crontab", "-"], input="\n".join(kept) + ("\n" if kept else ""), text=True)
    bin_path.unlink(missing_ok=True)
    env_path.unlink(missing_ok=True)
    print("[opl-private-probe] Uninstalled scheduled probe and local config cleanly.")
    return 0


def parse_cli_flag(*flags: str) -> str:
    for flag in flags:
        if flag in sys.argv:
            idx = sys.argv.index(flag)
            if idx + 1 < len(sys.argv):
                return sys.argv[idx + 1].strip()
        for arg in sys.argv[1:]:
            if arg.startswith(f"{flag}="):
                return arg.split("=", 1)[1].strip()
    return ""


def handle_install() -> int:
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
        shutil.copyfile(src_script, bin_path)
    bin_path.chmod(0o755)

    existing: dict[str, str] = {}
    if env_path.is_file():
        for raw in env_path.read_text(encoding="utf-8", errors="replace").splitlines():
            ln = raw.strip()
            if ln and not ln.startswith("#") and "=" in ln:
                k, v = ln.split("=", 1)
                existing[k.strip()] = v.strip().strip('"').strip("'")

    host_short = socket.gethostname().split(".")[0] or "private-node"
    final_site = site_arg or existing.get("SPACE_SITE_NAME") or f"{host_short} 监控空间"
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
            f'STATUS_INGEST_URL="{url_arg}"',
            f'STATUS_TENANT_TOKEN="{token_arg}"',
            f'SPACE_SITE_NAME="{final_site}"',
            "",
            "# 可选：自定义本机在大屏上显示的名称与角色",
            f'HOST_DISPLAY_NAME="{final_display}"',
            f'HOST_ROLE_LABEL="{final_role}"',
            "",
            "# 可选：挂载的数据盘或共享存储卷容量监控（逗号分隔：挂载路径=显示名，Linux 下留空也会自动发现大容量挂载盘）",
            f'PROBE_DISKS="{final_disks}"',
            "",
            "# 可选：按用户统计存储空间占用的父目录（逗号分隔：父目录路径=卷名；Linux 下留空默认按用户主目录统计，每 30 分钟低开销扫描一次）",
            f'PROBE_USER_STORAGE_DIRS="{final_user_dirs}"',
            "",
            "# 可选：局域网其他设备或 HTTP 推理服务（逗号分隔：名称=IP[:端口][@类别]）",
            f'PROBE_NODES="{final_nodes}"',
            "",
            "# 可选：备份目录新鲜度检查（逗号分隔：备份名称=目录路径:最大小时数）",
            f'PROBE_BACKUPS="{final_backups}"',
            "",
            "# 可选：UniFi Site Manager API Key",
            f'UNIFI_API_KEY="{final_unifi}"',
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
                f"    <string>{py_bin}</string>",
                f"    <string>{bin_path}</string>",
                "  </array>",
                "  <key>EnvironmentVariables</key><dict>",
                f"    <key>PROBE_ENV_FILE</key><string>{env_path}</string>",
                "  </dict>",
                "  <key>StartInterval</key><integer>300</integer>",
                "  <key>RunAtLoad</key><true/>",
                f"  <key>StandardOutPath</key><string>{log_file}</string>",
                f"  <key>StandardErrorPath</key><string>{log_file}</string>",
                "</dict></plist>",
            ]
        )
        plist_path.write_text(plist_xml, encoding="utf-8")
        uid = os.getuid() if hasattr(os, "getuid") else 501
        subprocess.run(["launchctl", "bootout", f"gui/{uid}/org.opl.status-private-probe"], stderr=subprocess.DEVNULL)
        subprocess.run(["launchctl", "bootstrap", f"gui/{uid}", str(plist_path)], check=False)
        sched_msg = f"macOS LaunchAgent (every 5m): {plist_path}"
    elif is_root and shutil.which("systemctl"):
        sysd_dir = ROOT_FS / "etc" / "systemd" / "system"
        (sysd_dir / "opl-private-probe.service").write_text(
            f"[Unit]\nDescription=OPL Status Private Space Probe\nAfter=network-online.target\n\n[Service]\nType=oneshot\nEnvironment=PROBE_ENV_FILE={env_path}\nExecStart={py_bin} {bin_path}\n",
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
            f"[Unit]\nDescription=OPL Status Private Space Probe (User)\n\n[Service]\nType=oneshot\nEnvironment=PROBE_ENV_FILE={env_path}\nExecStart={py_bin} {bin_path}\n",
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
        cur = subprocess.run(["crontab", "-l"], capture_output=True, text=True)
        kept = [ln for ln in (cur.stdout.splitlines() if cur.returncode == 0 else []) if "opl-private-probe.py" not in ln]
        kept.append(f'*/5 * * * * PROBE_ENV_FILE="{env_path}" "{py_bin}" "{bin_path}"')
        subprocess.run(["crontab", "-"], input="\n".join(kept) + "\n", text=True, check=False)
        sched_msg = "user crontab schedule (every 5m)"
    else:
        sched_msg = f"probe script installed at {bin_path}"

    os.environ["PROBE_ENV_FILE"] = str(env_path)
    print(f"[opl-private-probe] Installed ({sched_msg}). Config: {env_path}")
    return run_default_push()


def main() -> int:
    if "--uninstall" in sys.argv:
        return handle_uninstall()
    if "--install" in sys.argv:
        return handle_install()
    return run_default_push()


def run_default_push() -> int:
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
        else f"{base_url}/api/ingest/home-infra"
    )
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        ingest_url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": "opl-status-private-probe/1.2",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=12) as resp:
            resp_text = resp.read().decode("utf-8", errors="replace")
            print(f"[opl-private-probe] HTTP {resp.status}: {resp_text}")
            return 0 if 200 <= resp.status < 300 else 1
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8", errors="replace")
        sys.stderr.write(f"[opl-private-probe] HTTP {e.code}: {err_body}\n")
        return 1
    except Exception as e:
        sys.stderr.write(f"[opl-private-probe] push failed: {e}\n")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
