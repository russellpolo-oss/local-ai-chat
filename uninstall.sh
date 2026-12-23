#!/usr/bin/env bash
set -euo pipefail
if [[ $EUID -ne 0 ]]; then
  echo "Run with sudo: sudo ./uninstall.sh"
  exit 1
fi
systemctl disable --now local-ai-chat.service 2>/dev/null || true
rm -f /etc/systemd/system/local-ai-chat.service
systemctl daemon-reload
echo "Service removed. Application files and data were left untouched."
