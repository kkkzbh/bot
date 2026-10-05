#!/usr/bin/env bash
set -euo pipefail
rule_file="$(mktemp)"
trap 'rm -f "$rule_file"' EXIT
printf '%s\n' 'qqbot ALL=(root) NOPASSWD: /usr/bin/systemctl, /usr/bin/systemd-run' > "$rule_file"
visudo -cf "$rule_file"
install -o root -g root -m 0440 "$rule_file" /etc/sudoers.d/qqbot-service-control
