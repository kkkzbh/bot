#!/usr/bin/env bash
set -euo pipefail
root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../.." && pwd)"
config="${XDG_CONFIG_HOME:-$HOME/.config}/hbu-sms-sync/config.json"
test -f "$config"
chmod 600 "$config"
unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
mkdir -p "$unit_dir"
cat > "$unit_dir/hbu-sms-sync.service" <<UNIT
[Unit]
Description=Sync server SMS into the local KDE SMS relay
After=network-online.target kde-sms-relay.service
Wants=kde-sms-relay.service

[Service]
Type=simple
ExecStart=$(command -v node) "$root/scripts/runtime/hbu/sync-sms.mjs" "$config" %h/.local/state/hbu-sms-sync/state.json
Restart=on-failure
RestartSec=3
UMask=0077
NoNewPrivileges=yes

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable hbu-sms-sync.service
systemctl --user restart hbu-sms-sync.service
