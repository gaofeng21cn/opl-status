"""
OPL Status — Zero-Dependency Linux Host Telemetry Collector
Collects /proc loadavg, meminfo, net/dev, and root filesystem free space into
the standard HostTelemetryPayload JSON schema expected by POST /api/ingest/host.
"""
from __future__ import annotations

import datetime as dt
import json
import os
import shutil
import socket


def read_loadavg() -> tuple[float, float, float]:
    try:
        with open("/proc/loadavg", "r", encoding="utf-8") as fh:
            parts = fh.read().strip().split()
            return float(parts[0]), float(parts[1]), float(parts[2])
    except OSError:
        load1, load5, load15 = os.getloadavg()
        return float(load1), float(load5), float(load15)


def read_meminfo() -> dict[str, int]:
    values: dict[str, int] = {}
    try:
        with open("/proc/meminfo", "r", encoding="utf-8") as fh:
            for line in fh:
                if ":" not in line:
                    continue
                key, rest = line.split(":", 1)
                num = rest.strip().split()[0]
                if num.isdigit():
                    values[key.strip()] = int(num)
    except OSError:
        pass
    total_mib = round(values.get("MemTotal", 0) / 1024)
    avail_mib = round(values.get("MemAvailable", values.get("MemFree", 0)) / 1024)
    swap_total = values.get("SwapTotal", 0)
    swap_free = values.get("SwapFree", 0)
    swap_used_mib = max(0, round((swap_total - swap_free) / 1024))
    return {
        "memTotalMib": total_mib,
        "memAvailableMib": avail_mib,
        "memUsedMib": max(0, total_mib - avail_mib),
        "diskSwapUsedMib": swap_used_mib,
    }


def read_net_dev(preferred_iface: str | None) -> dict[str, int | str] | None:
    try:
        with open("/proc/net/dev", "r", encoding="utf-8") as fh:
            lines = fh.readlines()[2:]
    except OSError:
        return None

    best_iface = None
    best_rx = -1
    best_tx = 0
    for raw in lines:
        if ":" not in raw:
            continue
        iface, metrics = raw.split(":", 1)
        iface = iface.strip()
        if iface == "lo":
            continue
        cols = metrics.split()
        if len(cols) < 10:
            continue
        rx_bytes = int(cols[0])
        tx_bytes = int(cols[8])
        if preferred_iface and iface == preferred_iface:
            return {"iface": iface, "rxBytes": rx_bytes, "txBytes": tx_bytes}
        if rx_bytes > best_rx:
            best_iface = iface
            best_rx = rx_bytes
            best_tx = tx_bytes

    if best_iface is None:
        return None
    return {"iface": best_iface, "rxBytes": max(0, best_rx), "txBytes": best_tx}


def build_snapshot() -> dict[str, object]:
    host_id = os.environ.get("STATUS_HOST_ID", "").strip() or socket.gethostname()
    region = os.environ.get("STATUS_HOST_REGION", "").strip() or "core"
    preferred_iface = os.environ.get("STATUS_NET_IFACE", "").strip() or None

    load1, load5, load15 = read_loadavg()
    mem = read_meminfo()
    disk = shutil.disk_usage("/")
    disk_free_gib = round(disk.free / (1024 ** 3), 2)
    disk_used_pct = round((disk.used / disk.total) * 100.0, 1) if disk.total else 0.0
    net = read_net_dev(preferred_iface)

    now_iso = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    payload: dict[str, object] = {
        "hostId": host_id,
        "region": region,
        "collectedAt": now_iso,
        "verdict": "OK",
        "host": {
            "load1": round(load1, 2),
            "load5": round(load5, 2),
            "load15": round(load15, 2),
            **mem,
            "diskFreeGib": disk_free_gib,
            "diskUsedPct": disk_used_pct,
        },
    }
    if net:
        payload["network"] = net
    return payload


if __name__ == "__main__":
    print(json.dumps(build_snapshot()))
