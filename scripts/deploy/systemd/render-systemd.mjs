#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

function envValue(name, fallback = '') {
  const value = process.env[name];
  return value == null || value === '' ? fallback : value;
}

function requireEnv(name) {
  const value = envValue(name);
  if (!value) throw new Error(`missing required environment variable: ${name}`);
  return value;
}

function quote(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function writeUnit(dir, name, content) {
  writeFileSync(join(dir, name), `${content.trim()}\n`, 'utf8');
  console.log(`[systemd] wrote ${join(dir, name)}`);
}

const appDir = resolve(requireEnv('QQBOT_APP_DIR'));
const dataDir = resolve(requireEnv('QQBOT_DATA_DIR'));
const sharedDir = resolve(requireEnv('QQBOT_SHARED_DIR'));
const systemdDir = resolve(envValue('QQBOT_SYSTEMD_DIR', '/etc/systemd/system'));
const quadletDir = resolve(envValue('QQBOT_QUADLET_DIR', '/etc/containers/systemd'));
const journaldDropInDir = resolve(envValue('QQBOT_JOURNALD_DROP_IN_DIR', '/etc/systemd/journald.conf.d'));
const envServer = `${sharedDir}/.env.server`;
const envRuntime = `${sharedDir}/.env.runtime`;
const cloudflaredHbuJwTokenFile = resolve(envValue('QQBOT_CLOUDFLARED_HBU_JW_TOKEN_FILE', '/etc/cloudflared/qqbot-hbu-jw.token'));
const cloudflaredGenshinTokenFile = resolve(envValue('QQBOT_CLOUDFLARED_GENSHIN_TOKEN_FILE', '/etc/cloudflared/qqbot-genshin.token'));
const cloudflaredNteTokenFile = resolve(envValue('QQBOT_CLOUDFLARED_NTE_TOKEN_FILE', '/etc/cloudflared/qqbot-nte.token'));
const hbuWebVpnBrokerCredential = resolve(envValue('QQBOT_HBU_WEBVPN_BROKER_CREDENTIAL', `${sharedDir}/hbu/hbu-webvpn-broker.cred`));
const cloudflaredOriginUrl = envValue('QQBOT_CLOUDFLARED_ORIGIN_URL', 'http://127.0.0.1:5140');
const app = quote(appDir);
const data = quote(dataDir);
const server = quote(envServer);
const runtime = quote(envRuntime);
const hbuJwToken = quote(cloudflaredHbuJwTokenFile);
const genshinToken = quote(cloudflaredGenshinTokenFile);
const nteToken = quote(cloudflaredNteTokenFile);
const hbuBrokerCredential = quote(hbuWebVpnBrokerCredential);
const cloudflaredOrigin = quote(cloudflaredOriginUrl);
const embeddingRuntime = JSON.parse(readFileSync(new URL('../provision/embedding-runtime.json', import.meta.url), 'utf8'));
const pmhqImage = envValue('PMHQ_IMAGE', 'docker.io/linyuchen/pmhq');
const pmhqTag = envValue('PMHQ_TAG', 'latest');
const pmhqBindHost = envValue('PMHQ_BIND_HOST', '127.0.0.1');
const pmhqPort = envValue('PMHQ_PORT', '13000');

if (pmhqBindHost !== '127.0.0.1') throw new Error('server PMHQ_BIND_HOST must be 127.0.0.1');
if (!/^\d{2,5}$/.test(pmhqPort) || Number(pmhqPort) > 65535) throw new Error('invalid PMHQ_PORT');
if (!/^[A-Za-z0-9._/:@-]+$/.test(pmhqImage) || !/^[A-Za-z0-9._-]+$/.test(pmhqTag)) {
  throw new Error('invalid PMHQ image reference');
}

mkdirSync(systemdDir, { recursive: true });
mkdirSync(quadletDir, { recursive: true });
mkdirSync(journaldDropInDir, { recursive: true });

writeUnit(journaldDropInDir, 'qqbot-retention.conf', `
[Journal]
Storage=persistent
SystemMaxUse=4G
SystemKeepFree=20G
SystemMaxFileSize=256M
MaxFileSec=7day
`);

writeUnit(quadletDir, 'qqbot-pmhq.container', `
[Unit]
Description=QQBot PMHQ Service
After=network-online.target
Wants=network-online.target

[Container]
Image=${pmhqImage}:${pmhqTag}
ContainerName=pmhq
PublishPort=${pmhqBindHost}:${pmhqPort}:13000
EnvironmentFile=${sharedDir}/.env.pmhq
Volume=${dataDir}/pmhq/QQ:/root/.config/QQ:Z
Volume=${dataDir}/pmhq/entrypoint.sh:/qqbot-entrypoint.sh:ro
Entrypoint=/qqbot-entrypoint.sh
RunInit=true
StopTimeout=30
HealthCmd=curl -f http://localhost:13000/health
HealthInterval=30s
HealthTimeout=10s
HealthRetries=3
HealthStartPeriod=40s
HealthOnFailure=kill
Notify=healthy
Pull=newer

[Service]
WorkingDirectory=${data}/pmhq
Environment=CONTAINERS_CONF=${app}/config/podman/containers.conf
ExecStartPre=/usr/bin/env bash -lc 'mkdir -p "${data}/pmhq/QQ"'
# Copied out of the application tree so the running container never pins a deployment history.
ExecStartPre=/usr/bin/install -m 0755 ${app}/scripts/runtime/pmhq/pmhq-entrypoint.sh ${data}/pmhq/entrypoint.sh
ExecStartPre=${app}/scripts/runtime/pmhq/wait-pmhq-login-network.sh
Restart=on-failure
RestartSec=5
TimeoutStartSec=240
`);

writeUnit(quadletDir, 'qqbot-open-terminal.container', `
[Unit]
Description=QQBot Shared Task Workspace
After=network-online.target
Wants=network-online.target
PartOf=qqbot.target

[Container]
Image=ghcr.io/open-webui/open-terminal:latest
ContainerName=qqbot-open-terminal
WorkingDir=/home/user
PublishPort=127.0.0.1:18890:8000
EnvironmentFile=${sharedDir}/.env.open-terminal
Volume=${dataDir}/open-terminal:/home/user:Z
PodmanArgs=--memory=2g --cpus=2 --pids-limit=512
Pull=newer

[Service]
Restart=on-failure
RestartSec=5
TimeoutStartSec=900

[Install]
WantedBy=qqbot.target
`);

writeUnit(quadletDir, 'qqbot-embedding.container', `
[Unit]
Description=QQBot CPU Text Embedding
After=network-online.target
Wants=network-online.target
PartOf=qqbot.target

[Container]
Image=${embeddingRuntime.image}
ContainerName=qqbot-embedding
PublishPort=127.0.0.1:${embeddingRuntime.port}:8080
EnvironmentFile=${sharedDir}/.env.embedding
Volume=${dataDir}/embedding/models:/models:ro,Z
Exec=-m /models/${embeddingRuntime.model.file} --embedding --pooling last --host 0.0.0.0 --port 8080 -t 4 -c 8192 -b 2048 -ub 2048 -np 4
PodmanArgs=--memory=1536m --cpus=4 --pids-limit=256
HealthCmd=curl -fsS http://localhost:8080/health
HealthInterval=30s
HealthTimeout=10s
HealthRetries=3
HealthStartPeriod=60s
HealthOnFailure=kill
Notify=healthy
Pull=missing

[Service]
Restart=on-failure
RestartSec=5
TimeoutStartSec=180

[Install]
WantedBy=qqbot.target
`);

writeUnit(systemdDir, 'qqbot-llbot.service', `
[Unit]
Description=QQBot LLBot Service
After=network-online.target qqbot-pmhq.service
Wants=network-online.target qqbot-pmhq.service
PartOf=qqbot.target

[Service]
Type=simple
WorkingDirectory=${app}
EnvironmentFile=${server}
EnvironmentFile=-${runtime}
ExecStart=/usr/bin/env bash -lc 'cd "${app}" && exec ./scripts/runtime/llbot/run-llbot-host.sh'
Restart=always
RestartSec=5

[Install]
WantedBy=qqbot.target
`);

writeUnit(systemdDir, 'qqbot-hbu-webvpn.service', `
[Unit]
Description=QQBot HBU WebVPN and academic access
Wants=network-online.target
After=network-online.target tailscaled.service
PartOf=qqbot.target

[Service]
Type=exec
User=qqbot
Group=qqbot
WorkingDirectory=${app}
ExecStart=/usr/bin/node ${app}/services/hbu/main.mjs
LoadCredentialEncrypted=hbu-webvpn:${sharedDir}/hbu/hbu-webvpn.cred
LoadCredentialEncrypted=hbu-session-key:${sharedDir}/hbu/hbu-webvpn-session-key.cred
LoadCredentialEncrypted=hbu-webvpn-broker:${hbuBrokerCredential}
LoadCredentialEncrypted=hbu-cas:${sharedDir}/hbu/hbu-cas.cred
Environment=STATE_DIRECTORY=${dataDir}/hbu/webvpn
Environment=LISTEN_HOST=127.0.0.1
Environment=LISTEN_PORT=8787
Environment=TAILNET_HOST=km6.tailc5664b.ts.net
Environment=BROKER_LISTEN_HOST=127.0.0.1
Environment=BROKER_LISTEN_PORT=8789
Environment=GATEWAY_LISTEN_HOST=127.0.0.1
Environment=GATEWAY_LISTEN_PORT=8790
Environment=GATEWAY_PUBLIC_ORIGIN=https://km6.tailc5664b.ts.net:8443
Environment=STUDENT_AFFAIRS_GATEWAY_LISTEN_HOST=127.0.0.1
Environment=STUDENT_AFFAIRS_GATEWAY_LISTEN_PORT=8791
Environment=STUDENT_AFFAIRS_GATEWAY_PUBLIC_ORIGIN=https://km6.tailc5664b.ts.net:8444
Environment=CAS_CALLBACK_PUBLIC_ORIGIN=https://km6.tailc5664b.ts.net:10000
Environment=NODE_EXTRA_CA_CERTS=${appDir}/services/hbu/xcc-trust-ov-ssl-ca.pem
Restart=on-failure
RestartSec=10
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=${dataDir}/hbu/webvpn
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
RestrictRealtime=yes
LockPersonality=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6

[Install]
WantedBy=qqbot.target
`);

writeUnit(systemdDir, 'qqbot-sms-hub.service', `
[Unit]
Description=QQBot durable SMS ingress and HBU delivery
After=network-online.target qqbot-hbu-webvpn.service
Wants=network-online.target qqbot-hbu-webvpn.service
PartOf=qqbot.target

[Service]
Type=exec
User=qqbot
Group=qqbot
WorkingDirectory=${app}
LoadCredential=config:${sharedDir}/hbu/sms-hub.json
ExecStart=/usr/bin/node ${app}/scripts/runtime/hbu/sms-hub.mjs %d/config ${dataDir}/hbu/sms/messages.db
Restart=on-failure
RestartSec=3
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=${dataDir}/hbu/sms
PrivateTmp=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
MemoryMax=128M

[Install]
WantedBy=qqbot.target
`);

writeUnit(systemdDir, 'cloudflared-qqbot-sms.service', `
[Unit]
Description=QQBot public SMS ingress tunnel
After=network-online.target qqbot-sms-hub.service
Wants=network-online.target qqbot-sms-hub.service
PartOf=qqbot.target

[Service]
Type=exec
DynamicUser=yes
LoadCredential=tunnel-token:${sharedDir}/hbu/sms-tunnel.token
ExecStart=/usr/local/bin/cloudflared tunnel --no-autoupdate --edge-ip-version 4 run --token-file %d/tunnel-token
Restart=always
RestartSec=3
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes

[Install]
WantedBy=qqbot.target
`);

writeUnit(systemdDir, 'qqbot-hbu-provision.service', `
[Unit]
Description=QQBot HBU WebVPN credential setup
Wants=network-online.target
After=network-online.target tailscaled.service

[Service]
Type=exec
User=root
WorkingDirectory=${app}
ExecStart=/usr/bin/node ${app}/services/hbu/provision.mjs
LoadCredential=provision-token:/run/qqbot-hbu-provision-token
Environment=HBU_CREDENTIAL_DIRECTORY=${sharedDir}/hbu
Environment=LISTEN_HOST=127.0.0.1
Environment=LISTEN_PORT=8788
Environment=NODE_EXTRA_CA_CERTS=${appDir}/services/hbu/xcc-trust-ov-ssl-ca.pem
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ReadWritePaths=${sharedDir}/hbu
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
`);

writeUnit(systemdDir, 'qqbot-koishi.service', `
[Unit]
Description=QQBot Koishi Service
After=network-online.target qqbot-llbot.service qqbot-open-terminal.service qqbot-hbu-webvpn.service qqbot-voice-tts.service qqbot-voice-asr.service qqbot-embedding.service
Wants=network-online.target qqbot-llbot.service qqbot-open-terminal.service qqbot-hbu-webvpn.service qqbot-voice-tts.service qqbot-voice-asr.service qqbot-embedding.service
PartOf=qqbot.target

[Service]
Type=simple
User=qqbot
Group=qqbot
SupplementaryGroups=systemd-journal
WorkingDirectory=${app}
RuntimeDirectory=qqbot
RuntimeDirectoryMode=0700
EnvironmentFile=${server}
EnvironmentFile=-${runtime}
EnvironmentFile=${sharedDir}/.env.open-terminal
EnvironmentFile=${sharedDir}/.env.embedding
Environment=QQBOT_ENV_BASE_FILE=${server}
Environment=QQBOT_ENV_OVERRIDE_FILE=${runtime}
Environment=QQBOT_VOICE_TTS_ENV_FILE=${sharedDir}/.env.voice-tts
Environment=KOISHI_HOST=127.0.0.1
Environment=KOISHI_PORT=5141
Environment=HOME=${data}/qqbot-home
Environment=XDG_RUNTIME_DIR=/run/qqbot
Environment=CHATLUNA_BUNDLED_CONTEXT_PRESET_DIR=${app}/data/chathub/context-presets
Environment=CHATLUNA_RUNTIME_CONTEXT_PRESET_DIR=${data}/chathub/context-presets
Environment=CHATLUNA_BUNDLED_ROLE_PRESET_DIR=${app}/data/chathub/role-presets
Environment=CHATLUNA_RUNTIME_ROLE_PRESET_DIR=${data}/chathub/role-presets
Environment=CHATLUNA_ARCHIVE_DIR=${data}/chatluna/archive
Environment=CHATLUNA_SEARCH_SERVICE_ARTIFACT_DIR=${data}/chatluna/web-artifacts
LoadCredentialEncrypted=hbu-webvpn-broker:${hbuBrokerCredential}
Environment=HBU_JW_WEBVPN_BROKER_TOKEN_FILE=%d/hbu-webvpn-broker
ExecStartPre=/usr/bin/install -d -m 700 ${data}/chatluna/archive
ExecStartPre=/usr/bin/install -d -m 700 ${data}/chatluna/web-artifacts
ExecStartPre=/usr/bin/install -d -m 700 ${data}/chatluna/agents
ExecStart=/usr/bin/env bash -lc 'cd "${app}" && exec pnpm start:server'
TimeoutStopSec=60
Restart=always
RestartSec=5

[Install]
WantedBy=qqbot.target
`);

writeUnit(systemdDir, 'qqbot-voice-tts.service', `
[Unit]
Description=QQBot CPU Voice Synthesis
After=network-online.target
Wants=network-online.target
PartOf=qqbot.target
ConditionPathExists=${sharedDir}/.env.voice-tts

[Service]
Type=exec
User=qqbot
Group=qqbot
WorkingDirectory=${data}/voice/tts-runtime
EnvironmentFile=${sharedDir}/.env.voice-tts
Environment=QQBOT_VOICE_TTS_ENV_FILE=${sharedDir}/.env.voice-tts
Environment=PYTHONUNBUFFERED=1
ExecStart=/usr/bin/env bash ${app}/scripts/runtime/voice-tts/run-voice-tts-local.sh
ExecStartPost=/usr/bin/python3 ${app}/services/voice-tts/wait-ready.py
MemoryMax=6G
MemorySwapMax=0
OOMPolicy=kill
Restart=on-failure
RestartSec=5
TimeoutStartSec=330
TimeoutStopSec=30
KillMode=control-group

[Install]
WantedBy=qqbot.target
`);

writeUnit(systemdDir, 'qqbot-voice-asr.service', `
[Unit]
Description=QQBot CPU Voice Recognition
After=network-online.target
Wants=network-online.target
PartOf=qqbot.target
ConditionPathExists=${sharedDir}/.env.voice-asr

[Service]
Type=exec
User=qqbot
Group=qqbot
WorkingDirectory=${data}/voice/asr-runtime
EnvironmentFile=${sharedDir}/.env.voice-asr
Environment=PYTHONUNBUFFERED=1
ExecStart=${data}/voice/asr-runtime/venv/bin/python -m uvicorn app:APP --app-dir ${app}/services/voice-asr --host \${VOICE_ASR_HOST} --port \${VOICE_ASR_PORT}
ExecStartPost=/usr/bin/python3 ${app}/services/voice-asr/wait-ready.py
MemoryMax=1G
MemorySwapMax=0
OOMPolicy=kill
Restart=on-failure
RestartSec=5
TimeoutStartSec=90
TimeoutStopSec=15
KillMode=control-group

[Install]
WantedBy=qqbot.target
`);

writeUnit(systemdDir, 'cloudflared-qqbot-hbu-jw.service', `
[Unit]
Description=Cloudflare Tunnel qqbot-hbu-jw
After=network-online.target
Wants=network-online.target
PartOf=qqbot.target

[Service]
Type=simple
ExecStart=/usr/local/bin/cloudflared tunnel --no-autoupdate --protocol http2 run --token-file ${hbuJwToken} --url ${cloudflaredOrigin}
Restart=always
RestartSec=5

[Install]
WantedBy=qqbot.target
`);

writeUnit(systemdDir, 'cloudflared-qqbot-genshin.service', `
[Unit]
Description=Cloudflare Tunnel qqbot-genshin
After=network-online.target
Wants=network-online.target
PartOf=qqbot.target

[Service]
Type=simple
ExecStart=/usr/local/bin/cloudflared tunnel --no-autoupdate --protocol http2 run --token-file ${genshinToken} --url ${cloudflaredOrigin}
Restart=always
RestartSec=5

[Install]
WantedBy=qqbot.target
`);

writeUnit(systemdDir, 'cloudflared-qqbot-nte.service', `
[Unit]
Description=Cloudflare Tunnel qqbot-nte
After=network-online.target
Wants=network-online.target
PartOf=qqbot.target

[Service]
Type=simple
ExecStart=/usr/local/bin/cloudflared tunnel --no-autoupdate --protocol http2 run --token-file ${nteToken} --url ${cloudflaredOrigin}
Restart=always
RestartSec=5

[Install]
WantedBy=qqbot.target
`);

writeUnit(systemdDir, 'qqbot-control.service', `
[Unit]
Description=QQBot Management
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=qqbot
Group=qqbot
SupplementaryGroups=systemd-journal
WorkingDirectory=${app}
EnvironmentFile=${server}
EnvironmentFile=-${runtime}
Environment=QQBOT_ENV_BASE_FILE=${server}
Environment=QQBOT_ENV_OVERRIDE_FILE=${runtime}
Environment=QQBOT_VOICE_TTS_ENV_FILE=${sharedDir}/.env.voice-tts
ExecStart=/usr/bin/env node ${app}/dist/control/main.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
`);

writeUnit(systemdDir, 'qqbot.target', `
[Unit]
Description=QQBot Application Stack Target
Wants=qqbot-llbot.service qqbot-koishi.service qqbot-open-terminal.service qqbot-embedding.service qqbot-voice-tts.service qqbot-voice-asr.service cloudflared-qqbot-hbu-jw.service cloudflared-qqbot-genshin.service cloudflared-qqbot-nte.service qqbot-hbu-webvpn.service qqbot-sms-hub.service cloudflared-qqbot-sms.service
After=qqbot-llbot.service

[Install]
WantedBy=multi-user.target
`);
