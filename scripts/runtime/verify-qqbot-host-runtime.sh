#!/usr/bin/env bash
set -euo pipefail

SCOPE="${1:-full}"
case "${SCOPE}" in
  koishi|full) ;;
  *)
    echo "[verify] invalid scope: ${SCOPE}" >&2
    exit 2
    ;;
esac

PMHQ_CONTAINER="${QQBOT_PMHQ_CONTAINER_NAME:-pmhq}"
PMHQ_UNIT="${QQBOT_PMHQ_UNIT:-qqbot-pmhq.service}"
PMHQ_HEALTH_HOST="${QQBOT_PMHQ_HEALTH_HOST:-127.0.0.1}"
PMHQ_PORT="${PMHQ_PORT:-13000}"
PMHQ_LOGIN_NETWORK_PROBE_URL="${QQBOT_PMHQ_LOGIN_NETWORK_PROBE_URL:-https://im.qq.com/}"
LLBOT_WEBUI_PORT="${LLONEBOT_WEBUI_PORT:-3080}"
LLONEBOT_WS_PORT="${LLONEBOT_WS_PORT:-3001}"
LLBOT_UNIT="${QQBOT_LLBOT_UNIT:-qqbot-llbot.service}"
KOISHI_UNIT="${QQBOT_KOISHI_UNIT:-qqbot-koishi.service}"
CLOUDFLARED_HBU_JW_UNIT="${QQBOT_CLOUDFLARED_HBU_JW_UNIT:-cloudflared-qqbot-hbu-jw.service}"
CLOUDFLARED_GENSHIN_UNIT="${QQBOT_CLOUDFLARED_GENSHIN_UNIT:-cloudflared-qqbot-genshin.service}"
CLOUDFLARED_NTE_UNIT="${QQBOT_CLOUDFLARED_NTE_UNIT:-cloudflared-qqbot-nte.service}"
KOISHI_PORT="${KOISHI_PORT:-5141}"
VERIFY_SCRIPT_DIR="$(cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
QQBOT_APP_DIR="${QQBOT_APP_DIR:-$(cd -- "${VERIFY_SCRIPT_DIR}/../.." && pwd)}"
QQBOT_DATA_DIR="${QQBOT_DATA_DIR:-$(dirname "$(dirname "${QQBOT_APP_DIR}")")/data}"

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "[verify] missing command: $1" >&2
    exit 2
  fi
}

require_cmd node
require_cmd journalctl
require_cmd systemctl
require_cmd runuser
if [[ "${SCOPE}" == "full" ]]; then
  require_cmd podman
fi

node_http_probe() {
  local url="$1"
  local label="$2"

  node -e "
    const http = require('node:http');
    const req = http.get(process.argv[1], (res) => {
      if (res.statusCode && res.statusCode >= 200 && res.statusCode < 500) {
        console.log(process.argv[2] + ' OK');
        process.exit(0);
      }
      console.error(process.argv[2] + ' FAILED ' + String(res.statusCode));
      process.exit(1);
    });
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
    req.on('error', (error) => {
      console.error(process.argv[2] + ' ERROR ' + error.message);
      process.exit(1);
    });
  " "$url" "$label"
}

control_http_probe() {
  node -e '
    const http = require("node:http");
    const host = new URL(process.env.QQBOT_ADMIN_SSH_ORIGIN).host;
    const req = http.get({ hostname: "127.0.0.1", port: 5140, path: "/api/admin/v1/application", headers: { host } }, (res) => {
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => {
        try { process.exit(res.statusCode === 200 && JSON.parse(body).name === "QQBot" ? 0 : 1); }
        catch { process.exit(1); }
      });
    });
    req.setTimeout(10000, () => req.destroy(new Error("management probe timeout")));
    req.on("error", () => process.exit(1));
  '
}

node_ws_probe() {
  local url="$1"
  local label="$2"

  node -e "
    const ws = new WebSocket(process.argv[1]);
    const timeout = setTimeout(() => {
      console.error(process.argv[2] + ' TIMEOUT');
      process.exit(1);
    }, 5000);
    ws.addEventListener('open', () => {
      clearTimeout(timeout);
      console.log(process.argv[2] + ' OK');
      ws.close();
      process.exit(0);
    });
    ws.addEventListener('error', (event) => {
      clearTimeout(timeout);
      const error = event.error;
      console.error(process.argv[2] + ' ERROR ' + (error && error.message ? error.message : 'websocket connect failed'));
      process.exit(1);
    });
  " "$url" "$label"
}

container_is_running() {
  local running
  running="$(podman inspect --format '{{.State.Running}}' "${PMHQ_CONTAINER}" 2>/dev/null || echo false)"
  [ "${running}" = "true" ]
}

container_is_healthy() {
  local health
  health="$(podman inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}unknown{{end}}' "${PMHQ_CONTAINER}" 2>/dev/null || echo unknown)"
  [ "${health}" = "healthy" ] || [ "${health}" = "unknown" ]
}

container_has_no_restart_policy() {
  local policy
  policy="$(podman inspect --format '{{.HostConfig.RestartPolicy.Name}}' "${PMHQ_CONTAINER}" 2>/dev/null || echo missing)"
  [ -z "${policy}" ] || [ "${policy}" = "no" ]
}

container_has_default_route() {
  podman exec "${PMHQ_CONTAINER}" sh -lc \
    'grep -Eq "^[^[:space:]]+[[:space:]]+00000000[[:space:]]+" /proc/net/route'
}

container_can_reach_login_network() {
  podman exec "${PMHQ_CONTAINER}" sh -lc \
    'curl --noproxy "*" -fsS --connect-timeout 8 --max-time 15 "$1" -o /dev/null' \
    sh "${PMHQ_LOGIN_NETWORK_PROBE_URL}"
}

llbot_logs_contain() {
  local pattern="$1"
  journalctl -u "${LLBOT_UNIT}" --no-pager -n 500 2>/dev/null | grep -F "${pattern}" >/dev/null
}

systemd_unit_active() {
  local unit="$1"
  systemctl is-active --quiet "${unit}"
}

koishi_runs_as_qqbot() {
  [[ "$(systemctl show "${KOISHI_UNIT}" --property User --value)" == "qqbot" ]]
}

wait_until() {
  local description="$1"
  shift

  local attempt
  for attempt in $(seq 1 "${QQBOT_VERIFY_ATTEMPTS:-60}"); do
    if "$@"; then
      echo "${description}: OK"
      return 0
    else
      local status=$?
      if [[ "$status" == "2" ]]; then return 2; fi
    fi
    sleep 1
  done

  echo "${description}: FAILED" >&2
  return 1
}

print_koishi_diagnostics() {
  echo "== shared task container ==" >&2
  systemctl status qqbot-open-terminal.service --no-pager >&2 || true
  echo "== ${KOISHI_UNIT} status ==" >&2
  systemctl status "${KOISHI_UNIT}" --no-pager >&2 || true
  echo "== ${KOISHI_UNIT} logs ==" >&2
  journalctl -u "${KOISHI_UNIT}" --no-pager -n 200 2>/dev/null || true
}

print_full_diagnostics() {
  echo "== ${PMHQ_UNIT} status ==" >&2
  systemctl status "${PMHQ_UNIT}" --no-pager >&2 || true
  echo "== pmhq inspect ==" >&2
  podman inspect "${PMHQ_CONTAINER}" 2>/dev/null || true
  echo "== pmhq routes ==" >&2
  podman exec "${PMHQ_CONTAINER}" sh -lc 'cat /proc/net/route' >&2 || true
  echo "== pmhq resolv.conf ==" >&2
  podman exec "${PMHQ_CONTAINER}" sh -lc 'cat /etc/resolv.conf' >&2 || true
  echo "== pmhq login network probe ==" >&2
  podman exec "${PMHQ_CONTAINER}" sh -lc \
    'curl --noproxy "*" -I --connect-timeout 8 --max-time 15 "$1"' \
    sh "${PMHQ_LOGIN_NETWORK_PROBE_URL}" >&2 || true
  echo "== pmhq logs ==" >&2
  podman logs "${PMHQ_CONTAINER}" 2>&1 || true
  echo "== ${LLBOT_UNIT} logs ==" >&2
  journalctl -u "${LLBOT_UNIT}" --no-pager -n 200 2>/dev/null || true
  echo "== ${CLOUDFLARED_HBU_JW_UNIT} status ==" >&2
  systemctl status "${CLOUDFLARED_HBU_JW_UNIT}" --no-pager >&2 || true
  echo "== ${CLOUDFLARED_HBU_JW_UNIT} logs ==" >&2
  journalctl -u "${CLOUDFLARED_HBU_JW_UNIT}" --no-pager -n 200 2>/dev/null || true
  echo "== ${CLOUDFLARED_GENSHIN_UNIT} status ==" >&2
  systemctl status "${CLOUDFLARED_GENSHIN_UNIT}" --no-pager >&2 || true
  echo "== ${CLOUDFLARED_GENSHIN_UNIT} logs ==" >&2
  journalctl -u "${CLOUDFLARED_GENSHIN_UNIT}" --no-pager -n 200 2>/dev/null || true
  echo "== ${CLOUDFLARED_NTE_UNIT} status ==" >&2
  systemctl status "${CLOUDFLARED_NTE_UNIT}" --no-pager >&2 || true
  echo "== ${CLOUDFLARED_NTE_UNIT} logs ==" >&2
  journalctl -u "${CLOUDFLARED_NTE_UNIT}" --no-pager -n 200 2>/dev/null || true
  print_koishi_diagnostics
}

trap 'code=$?; if [ "$code" -ne 0 ]; then if [ "${SCOPE}" = full ]; then print_full_diagnostics; else print_koishi_diagnostics; fi; fi; exit "$code"' EXIT

wait_until "qqbot-control.service is active" systemd_unit_active qqbot-control.service
wait_until "management application API is reachable" control_http_probe
wait_until "${KOISHI_UNIT} is active" systemd_unit_active "${KOISHI_UNIT}"
wait_until "${KOISHI_UNIT} runs as qqbot" koishi_runs_as_qqbot
wait_until "shared task container is active" systemd_unit_active qqbot-open-terminal.service
open_terminal_ready() {
  node --input-type=module - "${QQBOT_DATA_DIR}/../shared/.env.open-terminal" <<'NODE'
import { readFile } from 'node:fs/promises';
try {
  const content = await readFile(process.argv[2], 'utf8');
  const key = content.match(/^OPEN_TERMINAL_API_KEY=(.+)$/m)?.[1];
  if (!key) throw new Error('task service credential is missing');
  const response = await fetch('http://127.0.0.1:18890/files/cwd', {
    headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error(`task service returned HTTP ${response.status}`);
  const body = await response.json();
  if ((body.data ?? body).cwd !== '/home/user') throw new Error('task service workspace must be /home/user');
} catch (error) { console.error(error.message); process.exitCode = 1; }
NODE
}
wait_until "shared task API is ready" open_terminal_ready
wait_until "koishi http endpoint is reachable" \
  node_http_probe "http://127.0.0.1:${KOISHI_PORT}/" "koishi http"
dialogue_runtime_ready() {
  node <<'NODE'
const http = require('node:http');
const host = new URL(process.env.QQBOT_ADMIN_SSH_ORIGIN).host;
const request = http.get({ hostname: '127.0.0.1', port: 5140, path: '/api/admin/v1/dialogue/health', headers: { host } }, response => {
  let body = '';
  response.on('data', chunk => { body += chunk; });
  response.on('end', () => {
    try {
      const value = JSON.parse(body);
      if (response.statusCode === 200 && value.state === 'ready') process.exit(0);
      if (value.state === 'failed') { console.error('Dialogue startup failed; inspect service logs.'); process.exit(2); }
      process.exit(1);
    } catch { process.exit(1); }
  });
});
request.setTimeout(3000, () => request.destroy(new Error('timeout')));
request.on('error', () => process.exit(1));
NODE
}
wait_until "dialogue runtime is ready" dialogue_runtime_ready
wait_until "campus connection service is active" systemd_unit_active qqbot-hbu-webvpn.service
wait_until "SMS receiver is active" systemd_unit_active qqbot-sms-hub.service
wait_until "SMS tunnel is active" systemd_unit_active cloudflared-qqbot-sms.service
wait_until "campus connection API is responding" node_http_probe http://127.0.0.1:8787/api/status "campus connection API"

if [[ -f "${QQBOT_DATA_DIR}/../shared/.env.voice-tts" ]]; then
  wait_until "CPU voice service is active" systemd_unit_active qqbot-voice-tts.service
  voice_runtime_ready() {
    node <<'NODE'
fetch('http://127.0.0.1:5162/healthz', { signal: AbortSignal.timeout(5000) })
  .then(async response => {
    const health = await response.json();
    if (!response.ok || health.status !== 'ok' || !health.running || health.device !== 'cpu' || health.isHalf !== false) {
      throw new Error('CPU voice model is not ready');
    }
  })
  .catch(error => { console.error(error.message); process.exitCode = 1; });
NODE
  }
  wait_until "CPU voice model is ready" voice_runtime_ready
fi
if [[ -f "${QQBOT_DATA_DIR}/../shared/.env.voice-asr" ]]; then
  wait_until "CPU voice recognition service is active" systemd_unit_active qqbot-voice-asr.service
  voice_recognition_ready() {
    node <<'NODE'
fetch('http://127.0.0.1:5161/healthz', { signal: AbortSignal.timeout(5000) })
  .then(async response => {
    const health = await response.json();
    if (!response.ok || health.status !== 'ok' || !health.modelLoaded) {
      throw new Error('CPU voice recognition model is not ready');
    }
  })
  .catch(error => { console.error(error.message); process.exitCode = 1; });
NODE
  }
  wait_until "CPU voice recognition model is ready" voice_recognition_ready
fi
if [[ -f "${QQBOT_DATA_DIR}/../shared/.env.embedding" ]]; then
  wait_until "embedding service is active" systemd_unit_active qqbot-embedding.service
  embedding_runtime_ready() {
    node --input-type=module - "${QQBOT_DATA_DIR}/../shared/.env.embedding" <<'NODE'
import { readFileSync } from 'node:fs';
const env = Object.fromEntries(readFileSync(process.argv[2], 'utf8').split('\n')
  .map(line => line.match(/^([A-Z_]+)=(.*)$/)).filter(Boolean).map(match => [match[1], match[2]]));
fetch(`${env.QQBOT_EMBEDDING_BASE_URL}/v1/embeddings`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${env.LLAMA_API_KEY}` },
  body: JSON.stringify({ input: ['ready'] }),
  signal: AbortSignal.timeout(5000),
})
  .then(async response => {
    const body = await response.json();
    if (!response.ok || !(body.data?.[0]?.embedding?.length > 0)) throw new Error(`embedding request failed: HTTP ${response.status}`);
  })
  .catch(error => { console.error(error.message); process.exitCode = 1; });
NODE
  }
  wait_until "embedding model is ready" embedding_runtime_ready
fi
if [[ "${SCOPE}" == "koishi" ]]; then
  exit 0
fi

wait_until "${CLOUDFLARED_HBU_JW_UNIT} is active" systemd_unit_active "${CLOUDFLARED_HBU_JW_UNIT}"
wait_until "${CLOUDFLARED_GENSHIN_UNIT} is active" systemd_unit_active "${CLOUDFLARED_GENSHIN_UNIT}"
wait_until "${CLOUDFLARED_NTE_UNIT} is active" systemd_unit_active "${CLOUDFLARED_NTE_UNIT}"
wait_until "${PMHQ_UNIT} is active" systemd_unit_active "${PMHQ_UNIT}"
wait_until "${PMHQ_CONTAINER} is running" container_is_running
wait_until "${PMHQ_CONTAINER} has no Podman restart policy" container_has_no_restart_policy
wait_until "${PMHQ_CONTAINER} has a default route" container_has_default_route
wait_until "${PMHQ_CONTAINER} can reach QQ login network" container_can_reach_login_network
wait_until "${PMHQ_CONTAINER} is healthy" container_is_healthy
wait_until "pmhq health endpoint is reachable" \
  node_http_probe "http://${PMHQ_HEALTH_HOST}:${PMHQ_PORT}/health" "pmhq health"
wait_until "${LLBOT_UNIT} is active" systemd_unit_active "${LLBOT_UNIT}"
wait_until "llbot webui is reachable" \
  node_http_probe "http://127.0.0.1:${LLBOT_WEBUI_PORT}/" "llbot webui"
wait_until "${LLBOT_UNIT} completes PMHQ WebSocket handshake" \
  llbot_logs_contain "PMHQ WebSocket 连接成功"
wait_until "koishi can reach llbot websocket" \
  node_ws_probe "ws://127.0.0.1:${LLONEBOT_WS_PORT}/" "koishi websocket"
