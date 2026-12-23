#!/usr/bin/env bash
set -euo pipefail
APP_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVICE_NAME="local-ai-chat"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
USER_NAME="${SUDO_USER:-$USER}"

if [[ $EUID -ne 0 ]]; then
  echo "Run this installer with sudo: sudo ./install.sh"
  exit 1
fi

if ! id "$USER_NAME" >/dev/null 2>&1; then
  echo "Could not determine the regular user account."
  exit 1
fi

python3 -m venv "$APP_DIR/.venv"
"$APP_DIR/.venv/bin/python" -m pip install --upgrade pip
"$APP_DIR/.venv/bin/pip" install -r "$APP_DIR/requirements.txt"

if [[ ! -f "$APP_DIR/config.env" ]]; then
  cp "$APP_DIR/config.env.example" "$APP_DIR/config.env"
fi

chown -R "$USER_NAME":"$(id -gn "$USER_NAME")" "$APP_DIR"
chmod +x "$APP_DIR/run.sh"

cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=Local AI Chat web interface for Ollama
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=$USER_NAME
Group=$(id -gn "$USER_NAME")
WorkingDirectory=$APP_DIR
EnvironmentFile=-$APP_DIR/config.env
ExecStart=$APP_DIR/.venv/bin/python $APP_DIR/app.py
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now "$SERVICE_NAME"
echo
echo "Installed and started $SERVICE_NAME."
echo "Open http://<this-computer-LAN-IP>:8080 from another computer."
echo "Check status: sudo systemctl status $SERVICE_NAME"
echo "Logs: sudo journalctl -u $SERVICE_NAME -f"
