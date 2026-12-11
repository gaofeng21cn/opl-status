#!/usr/bin/env bash
# OPL Status Shared & Private Space 1-Line Installer (macOS / Linux root / Linux rootless / WSL2)
set -euo pipefail

STATUS_URL=""
TENANT_TOKEN=""
SITE_NAME=""
DISPLAY_NAME_ARG=""
ROLE_LABEL_ARG=""
PROBE_DISKS_ARG=""
PROBE_USER_DIRS_ARG=""
PROBE_NODES_ARG=""
PROBE_BACKUPS_ARG=""
UNINSTALL="0"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --url|--endpoint) STATUS_URL="${2:-}"; shift 2 ;;
    --token) TENANT_TOKEN="${2:-}"; shift 2 ;;
    --site|--site-name) SITE_NAME="${2:-}"; shift 2 ;;
    --display-name) DISPLAY_NAME_ARG="${2:-}"; shift 2 ;;
    --role) ROLE_LABEL_ARG="${2:-}"; shift 2 ;;
    --disks) PROBE_DISKS_ARG="${2:-}"; shift 2 ;;
    --user-dirs) PROBE_USER_DIRS_ARG="${2:-}"; shift 2 ;;
    --nodes) PROBE_NODES_ARG="${2:-}"; shift 2 ;;
    --backups) PROBE_BACKUPS_ARG="${2:-}"; shift 2 ;;
    --uninstall) UNINSTALL="1"; shift ;;
    *) echo "Unknown argument: $1" >&2; exit 2 ;;
  esac
done

OS_NAME="$(uname -s)"
IS_ROOT="0"
if [[ "$(id -u)" == "0" ]]; then
  IS_ROOT="1"
fi

if [[ "$OS_NAME" == "Darwin" ]]; then
  BIN_PATH="$HOME/.local/bin/opl-private-probe.py"
  ENV_PATH="$HOME/.config/opl/private-probe.env"
  PLIST_PATH="$HOME/Library/LaunchAgents/org.opl.status-private-probe.plist"
elif [[ "$IS_ROOT" == "1" ]]; then
  BIN_PATH="/usr/local/bin/opl-private-probe.py"
  ENV_PATH="/etc/opl-private-probe.env"
else
  BIN_PATH="$HOME/.local/bin/opl-private-probe.py"
  ENV_PATH="$HOME/.config/opl/private-probe.env"
fi

if [[ "$UNINSTALL" == "1" ]]; then
  if [[ "$OS_NAME" == "Darwin" ]]; then
    launchctl bootout "gui/$(id -u)/org.opl.status-private-probe" >/dev/null 2>&1 || true
    rm -f "$PLIST_PATH"
  elif [[ "$IS_ROOT" == "1" ]] && command -v systemctl >/dev/null 2>&1; then
    systemctl disable --now opl-private-probe.timer >/dev/null 2>&1 || true
    rm -f /etc/systemd/system/opl-private-probe.timer /etc/systemd/system/opl-private-probe.service
    systemctl daemon-reload >/dev/null 2>&1 || true
  else
    systemctl --user disable --now opl-private-probe.timer >/dev/null 2>&1 || true
    rm -f "$HOME/.config/systemd/user/opl-private-probe.timer" "$HOME/.config/systemd/user/opl-private-probe.service"
    if command -v crontab >/dev/null 2>&1; then
      (crontab -l 2>/dev/null | grep -v "opl-private-probe.py" || true) | crontab - 2>/dev/null || true
    fi
  fi
  rm -f "$BIN_PATH" "$ENV_PATH"
  echo "[opl-private-probe] Uninstalled cleanly."
  exit 0
fi

STATUS_URL="${STATUS_URL%/}"
if [[ -z "$STATUS_URL" || -z "$TENANT_TOKEN" ]]; then
  echo "Usage: curl -fsSL <ORIGIN>/agents/install-private-probe.sh | bash -s -- --url <ORIGIN> --token <opls_token> [--site '课题组计算资源池'] [--display-name 'GPU-01 (2x4090)'] [--role '深度学习训练节点'] [--disks '/data=共享数据盘']" >&2
  exit 2
fi

PYTHON_BIN="$(command -v python3 || true)"
if [[ -z "$PYTHON_BIN" ]]; then
  echo "Error: python3 (3.9+) is required." >&2
  exit 1
fi

mkdir -p "$(dirname "$BIN_PATH")" "$(dirname "$ENV_PATH")"
curl -fsSL "${STATUS_URL}/agents/private-probe.py" -o "$BIN_PATH"
chmod 755 "$BIN_PATH"

read_existing_key() {
  local key="$1"
  if [[ -f "$ENV_PATH" ]]; then
    grep -E "^${key}=" "$ENV_PATH" | head -n1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' || true
  fi
}

EXISTING_SITE="$(read_existing_key SPACE_SITE_NAME)"
EXISTING_DISPLAY="$(read_existing_key HOST_DISPLAY_NAME)"
EXISTING_ROLE="$(read_existing_key HOST_ROLE_LABEL)"
EXISTING_DISKS="$(read_existing_key PROBE_DISKS)"
EXISTING_USER_DIRS="$(read_existing_key PROBE_USER_STORAGE_DIRS)"
EXISTING_NODES="$(read_existing_key PROBE_NODES)"
EXISTING_BACKUPS="$(read_existing_key PROBE_BACKUPS)"
EXISTING_UNIFI="$(read_existing_key UNIFI_API_KEY)"

FINAL_SITE="${SITE_NAME:-${EXISTING_SITE:-$(hostname -s 2>/dev/null || hostname) 监控空间}}"
FINAL_DISPLAY="${DISPLAY_NAME_ARG:-$EXISTING_DISPLAY}"
FINAL_ROLE="${ROLE_LABEL_ARG:-$EXISTING_ROLE}"
FINAL_DISKS="${PROBE_DISKS_ARG:-$EXISTING_DISKS}"
FINAL_USER_DIRS="${PROBE_USER_DIRS_ARG:-$EXISTING_USER_DIRS}"
FINAL_NODES="${PROBE_NODES_ARG:-$EXISTING_NODES}"
FINAL_BACKUPS="${PROBE_BACKUPS_ARG:-$EXISTING_BACKUPS}"

umask 077
cat > "$ENV_PATH" <<EOF
# OPL Status Shared & Private Space Probe Configuration (0600)
STATUS_INGEST_URL="${STATUS_URL}"
STATUS_TENANT_TOKEN="${TENANT_TOKEN}"
SPACE_SITE_NAME="${FINAL_SITE}"

# 可选：自定义本机在大屏上显示的名称与角色（多台算力机联合上报至同一共享大屏时使用）
HOST_DISPLAY_NAME="${FINAL_DISPLAY}"
HOST_ROLE_LABEL="${FINAL_ROLE}"

# 可选：额外挂载的数据盘或高速暂存盘容量监控（逗号分隔，格式：挂载路径=显示名；Linux 下留空也会自动发现大容量挂载盘）
PROBE_DISKS="${FINAL_DISKS}"

# 可选：按用户统计存储占用的父目录（逗号分隔，格式：父目录路径=卷名；Linux 下留空默认按用户主目录统计，每 30 分钟低开销扫描一次）
PROBE_USER_STORAGE_DIRS="${FINAL_USER_DIRS}"

# 可选：添加局域网其他设备或 HTTP 推理服务（逗号分隔，格式：名称=IP[:端口][@类别] 或 名称=https://地址）
# 类别支持：compute / nas / router / gateway / power / service
PROBE_NODES="${FINAL_NODES}"

# 可选：检查本地或挂载的备份目录新鲜度（逗号分隔，格式：备份名=/路径:最大小时数）
PROBE_BACKUPS="${FINAL_BACKUPS}"

# 可选：填入 UniFi Site Manager API Key 自动同步名下全部站点与网络设备
UNIFI_API_KEY="${EXISTING_UNIFI}"
EOF
chmod 600 "$ENV_PATH"

echo "[opl-private-probe] Running initial telemetry push..."
PROBE_ENV_FILE="$ENV_PATH" "$PYTHON_BIN" "$BIN_PATH"

if [[ "$OS_NAME" == "Darwin" ]]; then
  mkdir -p "$(dirname "$PLIST_PATH")"
  cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>org.opl.status-private-probe</string>
  <key>ProgramArguments</key>
  <array>
    <string>${PYTHON_BIN}</string>
    <string>${BIN_PATH}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PROBE_ENV_FILE</key>
    <string>${ENV_PATH}</string>
  </dict>
  <key>StartInterval</key>
  <integer>300</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  <string>/tmp/opl-private-probe.log</string>
  <key>StandardErrorPath</key>
  <string>/tmp/opl-private-probe.log</string>
</dict>
</plist>
EOF
  launchctl bootout "gui/$(id -u)/org.opl.status-private-probe" >/dev/null 2>&1 || true
  launchctl bootstrap "gui/$(id -u)" "$PLIST_PATH"
  echo "[opl-private-probe] Installed macOS LaunchAgent (every 5 min). Config: $ENV_PATH"
elif [[ "$IS_ROOT" == "1" ]] && command -v systemctl >/dev/null 2>&1; then
  cat > /etc/systemd/system/opl-private-probe.service <<EOF
[Unit]
Description=OPL Status Private Space Telemetry Probe
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=PROBE_ENV_FILE=${ENV_PATH}
ExecStart=${PYTHON_BIN} ${BIN_PATH}
EOF
  cat > /etc/systemd/system/opl-private-probe.timer <<EOF
[Unit]
Description=Run OPL Status Private Space Probe every 5 minutes

[Timer]
OnBootSec=45s
OnUnitActiveSec=5min
AccuracySec=15s
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now opl-private-probe.timer
  echo "[opl-private-probe] Installed systemd timer opl-private-probe.timer (every 5 min). Config: $ENV_PATH"
elif command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  mkdir -p "$HOME/.config/systemd/user"
  cat > "$HOME/.config/systemd/user/opl-private-probe.service" <<EOF
[Unit]
Description=OPL Status Private Space Telemetry Probe (User)

[Service]
Type=oneshot
Environment=PROBE_ENV_FILE=${ENV_PATH}
ExecStart=${PYTHON_BIN} ${BIN_PATH}
EOF
  cat > "$HOME/.config/systemd/user/opl-private-probe.timer" <<EOF
[Unit]
Description=Run OPL Status Private Space Probe every 5 minutes (User)

[Timer]
OnBootSec=45s
OnUnitActiveSec=5min
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl --user daemon-reload
  systemctl --user enable --now opl-private-probe.timer
  echo "[opl-private-probe] Installed user systemd timer (every 5 min). Config: $ENV_PATH"
elif command -v crontab >/dev/null 2>&1; then
  CRON_LINE="*/5 * * * * PROBE_ENV_FILE=\"${ENV_PATH}\" \"${PYTHON_BIN}\" \"${BIN_PATH}\" >/tmp/opl-private-probe.log 2>&1"
  (crontab -l 2>/dev/null | grep -v "opl-private-probe.py" || true; echo "$CRON_LINE") | crontab -
  echo "[opl-private-probe] Installed user crontab schedule (every 5 min). Config: $ENV_PATH"
else
  echo "[opl-private-probe] Probe installed at $BIN_PATH (config: $ENV_PATH). Schedule it every 5 minutes."
fi
