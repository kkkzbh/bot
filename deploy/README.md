# QQBot Production Deploy

Production is deployed as one clean instance on `km6`. The server runs the full stack: PMHQ, LLBot, and Koishi.

## Layout

```text
/opt/qqbot/
  app/        active application instance, replaced on each deploy
  data/       runtime data, preserved across deploys
  shared/     env files and secrets, preserved across deploys
  backup/     the two latest deployment histories; active recovery material during a transaction
  incoming/   upload area, cleared after deploy
  .staging/   install transaction area, cleared after deploy
```

`app` contains the bundled `qqbot` tree; official ChatLuna npm packages are installed from the lockfile. `data` contains databases, QQ login state, LLBot runtime state, ChatLuna storage, runtime context and role preset catalogs, stickers, and caches. `shared` contains `.env.server` and the generated `.env.runtime`.

The deploy scripts replace `/opt/qqbot/app`, clear `/opt/qqbot/incoming` and `/opt/qqbot/.staging`, and rotate `/opt/qqbot/backup`. They preserve `/opt/qqbot/data` and `/opt/qqbot/shared`.

Deployment history is fixed at **two previous application versions**, in addition
to the running application. After a deployment passes its gates, or an offline
failure has been successfully restored, the installer keeps the two newest
`deploy-<UTC timestamp>-<pid>` directories containing a previous application and
removes older histories and completed recovery scratch directories. Ordering
uses the transaction timestamp, not filesystem modification times.

Retention runs under the deployment lock after the durable transaction record
has been removed. An interrupted transaction, failed runtime gate, or explicit
`keep-stopped` installation preserves its recovery material until resolved.
Cleanup failure is reported without rolling back a completed deployment.
`backup/` belongs exclusively to deployment transactions; do not place ad-hoc
copies there. Symlinked backup roots and mounted filesystems inside deletion
targets are rejected before any removal.
PMHQ's supervisor uses `data/pmhq` as its working directory so it does not retain
a reference to an application directory after deployment moves it into history.
The image's startup script runs without signal handlers, so PMHQ starts through
`scripts/pmhq-entrypoint.sh`, copied to `data/pmhq/entrypoint.sh` before each start,
under Podman's init process. A stop sends SIGTERM to QQ and waits up to 30 seconds for
it to exit before Podman kills the container. Deployment does not restart PMHQ; a changed
PMHQ unit takes effect at the next `systemctl restart qqbot-pmhq`.

## First-time server setup

Create the local server env file before the first deploy:

```bash
cp config/.env.server.example .env.server
```

Fill the real server values in `.env.server`. `deploy/deploy.sh` creates the remote `/opt/qqbot` directories and installs `.env.server` to `/opt/qqbot/shared/.env.server` when the remote file does not exist. Existing remote server env is preserved.

The native Console requires its browser-facing Origin before deployment:

```dotenv
QQBOT_ADMIN_ORIGIN=https://admin.example.com
QQBOT_ADMIN_SSH_ORIGIN=http://127.0.0.1:5140
```

`QQBOT_ADMIN_ORIGIN` must exactly match the Tailnet browser origin. `QQBOT_ADMIN_SSH_ORIGIN` must match the browser origin created by the SSH local forward. Neither value may include a path. The installer validates both values before replacing the active application. The management process listens on `127.0.0.1:5140`; Koishi listens on `127.0.0.1:5141`. Tailscale Serve and SSH local forwarding continue to use port 5140.

The Admin server authenticates the transport before serving either Console or
the API. The SSH origin is accepted only over a loopback socket. Every
non-loopback browser origin must arrive through Tailscale Serve with its
`Tailscale-User-Login` identity header. Host and Origin checks remain separate
authorization boundaries for routing and mutations.

The ChatLuna Agent Console is mounted at `/koishi-console`, with its WebSocket
API at `/koishi-console/status`. A dedicated guard applies the same Host,
loopback transport, and Tailscale identity checks to both HTTP and WebSocket
traffic. Public Cloudflare bind hostnames cannot reach Console terminal, file,
or MCP configuration capabilities.

Install the Cloudflare Tunnel token on the server before deploying the HBU JW public bind page:

```bash
cloudflared tunnel token qqbot-hbu-jw | ssh km6 'install -d -m 700 /etc/cloudflared && umask 177 && cat > /etc/cloudflared/qqbot-hbu-jw.token'
```

Each bound QQ identity owns an encrypted CAS session. Set the HBU JW plugin’s `casSessionTtlMs` to `259200000` in Console to reuse that session for up to three days; the provider may expire it earlier.

Install the Cloudflare Tunnel token for the Genshin bind page:

```bash
cloudflared tunnel token qqbot-genshin | ssh km6 'install -d -m 700 /etc/cloudflared && umask 177 && cat > /etc/cloudflared/qqbot-genshin.token'
```

## Deploy

From the local checkout:

```bash
cd ~/code/qqbot
deploy/deploy.sh km6
```

The local script first removes any stale partial upload at `/opt/qqbot/incoming/qqbot.tar.gz.upload`, then compares the current `qqbot` commit SHA with `/opt/qqbot/app/build-manifest.json`. If the server already has the same commit, deploy exits without running typecheck, tests, build, upload, or install. Set `QQBOT_FORCE_DEPLOY=1` to force a full deploy.

The `qqbot` package is always built and bundled from the current `HEAD` commit. The archived HEAD installs its own dependencies with `pnpm install --frozen-lockfile`. Local uncommitted `qqbot` changes may exist during deploy; they are ignored and are not copied into the deployment artifact. The temporary `HEAD` snapshot lives under `.runtime/tmp/deploy/<run-id>` and is removed when the deploy command exits.

When a full deploy is required, the script runs typecheck, tests, build, packages `qqbot` with its npm lockfile, uploads one tarball, and asks the server installer to replace the single active instance. LLBot release zips are cached locally under `.runtime/tmp/deploy-cache`.

Deployment accepts Model Config V4 and the current Context/Role documents. Initialize and validate these documents before installation. Natural-trigger settings are owned by the native plugin configuration in `koishi.yml`.

The installer disables `qqbot.target` and persists a deployment transaction before offline changes. It snapshots the application and runtime data together. Failures before startup restore that snapshot; failures after startup retain the new data and require roll-forward repair. Successful verification re-enables the target and clears the transaction.

The bundle includes `installer.sh`, `deployment-transaction.sh`, and `runtime-ownership.sh`. The installer applies the ownership module after stopping the stack and taking snapshots; the module prepares shared access, then restricts runtime credentials and key files. Its filesystem behavior is tested independently of system service operations.

Use `QQBOT_DEPLOY_MODE=upload-only` to upload a bundle, or `QQBOT_DEPLOY_ACTIVATION_MODE=keep-stopped` to install with the target stopped.

## Services

The installer grants `qqbot` passwordless root execution of `/usr/bin/systemctl` and `/usr/bin/systemd-run` through `/etc/sudoers.d/qqbot-service-control`. The admin backend uses `sudo -n` for system service changes and delayed restart jobs.

The management origin redirects to `/koishi-console/`. Koishi Config, Status and
Logger provide native plugin configuration and monitoring. ChatLuna Agent owns
its tools, MCP, skills, computer, subagents and scheduled tasks. QQBot Console
extensions provide a home dashboard that replaces Koishi's welcome page, model
authentication, context presets and one operations page containing services and operational events. Logs use
Koishi's native Logs page, and voice synthesis diagnostics appear on the voice plugin's
own Config page.

Ordinary plugin configuration, including natural triggers, uses the native Config page.
Environment values referenced by `${{ env.NAME }}` there are deployment secrets kept in
`/opt/qqbot/shared/.env.server` and edited over SSH; explicit values entered in Config
take precedence over those expressions. Model,
preset and Agent documents retain their existing persistent stores.

On upgrade, an existing natural-trigger `configPath` is migrated from its saved JSON
document into the same plugin instance in YAML. Pending saved changes are applied
when the plugin starts. Aliases, disabled state, filters and group placement remain
intact. Missing or invalid files, unsupported expressions and mixed native/file
settings stop deployment. The original JSON is retained for rollback; after migration
the runtime reads only native configuration and the installer removes the obsolete
`QQBOT_NATURAL_TRIGGER_CONFIG_PATH` environment assignment.

Plugin switches, allowlists, languages, schedules, route paths and numeric settings are
literal values in `koishi.yml`, with defaults declared by each plugin schema.
Edit them on the native Config page; the environment form does not expose these
settings. Environment values are reserved for secrets, service endpoints,
listener parameters, storage locations and host-process launch configuration.
The reply plugin owns voice enablement and language. The feature-policy plugin
owns `realtimeMessageEnabled` and `replyInterruptEnabled`. Voice is disabled on
fresh installs; provision the local CPU ASR service before enabling input and the
local CPU TTS service before enabling output. The voice language setting drives both
the model's voice text and the TTS reading language. The offline voice environment validator checks
endpoint credentials; the reply plugin validates enablement at startup.

During an upgrade, the installer converts recognized plugin environment
expressions in the operator-owned YAML into their effective values, reading
`.env.server` followed by `.env.runtime` with the startup override rules.
Literal overrides, plugin aliases, disabled plugins and groups are preserved.
The feature-policy switches are initialized from the previous environment only
when absent in the plugin configuration. Existing voice enablement is preserved.
Unsupported expressions or invalid numeric values stop installation before
startup. The conversion is idempotent; migrated environment keys no longer
control these settings and can be removed from the shared environment files
after a successful upgrade. Deployment snapshots retain the prior configuration.

Local plugins are linked packages named `@qqbot/koishi-plugin-*`, generated with
their manifests during the runtime build. YAML references them as `@qqbot/*` so
the native package scanner can discover their schemas. The `group:qqbot` ID is
distinct from the loader's reserved `entry` scope. Deployment explicitly migrates
the former relative plugin paths and group ID while preserving operator values.

The template groups plugins by purpose and labels every group and plugin with
`$label`. Infrastructure (connections, console, runtime policies and the campus
account foundation) sits in the collapsed “系统底座” group, ahead of the feature
groups it serves. Group summaries use the QQ command and their native plugin settings. On deployment, a flat operator tree under `group:qqbot` is
regrouped once to match the template, keeping aliases, disabled state and values;
missing labels are filled from the template on every deployment. After adoption,
operator regrouping and renamed labels are preserved.

Console edits to `koishi.yml` survive restarts and deployment. The installer adopts
the Console-enabled template once, then carries the operator-owned YAML from the
active application into the replacement. Future structural plugin changes need
an explicit configuration migration. Deployment snapshots include this YAML.

Feature commands use Koishi's native commands. The installer converts each
feature plugin's former `allowedGroups` into its plugin `$filter` (private chats
plus the listed groups; an empty group-summary list keeps every group), removes
the retired `naturalTriggerEnabled` and `naturalTriggerGroups` settings, and sets
the root `prefix: []` so group commands must mention the bot. A plugin that has
both `allowedGroups` and a `$filter` stops installation until they are reconciled.
The application directory is writable by qqbot because the native loader saves
configuration by atomic rename. Configuration files remain private (0600).

### Hot configuration reload

Saving a plugin's settings in Console reconfigures that plugin without restarting
Koishi. The pinned `@koishijs/loader@4.6.11` patch in `patches/` resolves expressions
before updating leaf plugins, just as initial loading does. Group configurations
retain their child expressions, and YAML retains the original expressions rather
than resolved secrets. Install with the repository's pinned pnpm and lockfile so
the patch is applied. When upgrading the loader, run `koishi-config-reload.test.ts`
against the new version before removing or updating the patch.

Reply, model guard, stickers, attachments and native feature chat register their
ChatLuna middleware with the owning plugin context. Unloading releases those
handlers before the replacement registers them. Invalid voice service URLs fail
at configuration time without logging their values.

Chaoxing stops admitting work, stops its timers, interrupts study execution at a
checkpoint and waits for admitted requests and account operations to settle.
The replacement then recovers persisted jobs. A cancelled intermediate reload
cannot start a worker. In-flight upstream requests may delay this handover until
they complete or time out; pending account commands receive a retry message.

These guarantees cover configuration updates with the existing database and
infrastructure services running. Changing shared environment files, application
code, database drivers or transport services still uses a service restart and the
deployment workflow. Other plugins' in-flight workloads require their own
lifecycle verification.

The QQBot operations extension exposes Start, Stop and Restart. Internal components
appear in a collapsed status section.

`qqbot-control.service` owns the management reverse proxy, application lifecycle API and
redacted journal access. It starts independently at boot and remains available
when QQBot is stopped. Console pages require Koishi to be running; recover a stopped
Koishi with SSH/systemctl or the authenticated lifecycle API. Runtime-specific management APIs and public feature pages
are forwarded to Koishi on port 5141; they become unavailable when Koishi stops.
The existing public Tunnel hostnames and token-file credentials remain in use.

Application operations have explicit scope:

| Operation | Components |
| --- | --- |
| Start | PMHQ, LLBot, Koishi, configured CPU ASR/TTS, both public Tunnels |
| Stop | PMHQ, LLBot, Koishi, configured CPU ASR/TTS, both public Tunnels |
| Restart | LLBot, Koishi, configured CPU ASR/TTS and both Tunnels; preserve the QQ login process in PMHQ |

The application controller aggregates all component states; an active target with
a stopped or failed component is degraded. Concurrent lifecycle operations and
operations during an unfinished deployment transaction are rejected.

Systemd retains the process boundaries for maintenance:

```text
qqbot-control.service       management (outside qqbot.target)
qqbot-pmhq.service          QQ client, owned by Quadlet
qqbot.target
  qqbot-llbot.service       OneBot interface
  qqbot-koishi.service      bot, AI and feature runtime
  qqbot-voice-tts.service   CPU voice synthesis, when shared/.env.voice-tts exists
  qqbot-voice-asr.service   CPU voice recognition, when shared/.env.voice-asr exists
  cloudflared-qqbot-hbu-jw.service
  cloudflared-qqbot-genshin.service
```

`qqbot.target` is the internal application-worker group. Stopping that target
alone preserves PMHQ; the management page's Stop operation includes PMHQ.
LLBot maintenance restarts do not restart Koishi. `hbu-webvpn-agent` remains an
externally managed shared dependency.

Quadlet is the only PMHQ lifecycle owner. Its healthcheck delays systemd readiness until `/health` succeeds, kills an unhealthy container, and lets systemd restart it. The dedicated `/opt/qqbot/shared/.env.pmhq` contains only PMHQ container environment values and is regenerated with mode `0600` during deploy. Podman's global restart-policy helper does not start PMHQ.

Do not restart or recreate PMHQ during ordinary deploys, code updates, or bot restarts. PMHQ contains the QQ desktop device profile; touching it can make QQ treat the server as a new device. Restart LLBot and Koishi for normal runtime recovery.

Deployments use the PMHQ Quadlet service and preserve `/opt/qqbot/data/pmhq/QQ`. Application deployments leave the running PMHQ unit untouched.

## Operations

```bash
ssh km6 'systemctl status qqbot-control.service qqbot.target qqbot-pmhq.service qqbot-llbot.service qqbot-koishi.service cloudflared-qqbot-hbu-jw.service cloudflared-qqbot-genshin.service --no-pager'
ssh km6 'journalctl -u qqbot-koishi.service -f'
ssh km6 'journalctl -u cloudflared-qqbot-hbu-jw.service -f'
ssh km6 'journalctl -u cloudflared-qqbot-genshin.service -f'
ssh km6 'systemctl restart qqbot-llbot.service qqbot-koishi.service'
ssh km6 'systemctl restart qqbot.target'
ssh km6 'systemctl stop qqbot.target qqbot-pmhq.service'
ssh km6 'bash /opt/qqbot/app/qqbot/deploy/verify.sh full'
```

Use `systemctl restart qqbot-pmhq.service` only for explicit QQ login recovery. `scripts/server-recover-qq-login.sh` temporarily changes the dedicated PMHQ environment, restarts PMHQ, and restores the original quick-login value after manual recovery.

## CPU voice synthesis

Production voice output runs entirely on km6. The reply plugin calls
`http://127.0.0.1:5162/synthesize`; the authenticated gateway serializes requests
to GPT-SoVITS at `127.0.0.1:9880`. Both listeners bind to loopback.

- Models and white/black Sakiko reference audio: `/opt/qqbot/data/voice/tts-local`.
- Persistent Python environment, inference source, language resources and generated model configuration: `/opt/qqbot/data/voice/tts-runtime`.
- Private gateway configuration: `/opt/qqbot/shared/.env.voice-tts`, owned by `qqbot`, mode `0600`; start from `config/voice-tts.server.example`.
- Bot endpoint and credential: `QQ_VOICE_TTS_BASE_URL=http://127.0.0.1:5162` and `QQ_VOICE_TTS_API_KEY` in the shared bot environment. Use the same key as `VOICE_TTS_API_KEY` in the gateway configuration.

The verified runtime uses Python 3.12.12, torch/torchaudio 2.5.1+cpu,
torchvision 0.20.1+cpu and GPT-SoVITS revision
`2d9193b0d3c0eae0c3a14d8c68a839f1bae157dc`. Provision these assets before
creating the gateway environment file. Keep the runtime outside the replaceable
application tree. The application bundle owns the gateway and launch scripts.

The server template selects CPU FP32 and six computation threads. The reply
plugin sends its `voiceOutputLanguage` (zh, ja, en or auto) with every request, so
changing the language or voice style on the Config page takes effect without editing
the gateway; `VOICE_TTS_TEXT_LANG` applies only to requests without a language.

`qqbot-voice-tts.service` belongs to `qqbot.target`, waits for model health before
startup completes, and restarts on failure. Its process group is capped at 6 GiB
with swap disabled; synthesis is single-request-at-a-time. Koishi starts after
this service. Missing `.env.voice-tts` means the optional service is skipped;
once provisioned it appears in application operations and runtime logs.
The deploy verifier checks that the CPU model is ready. Deployments snapshot
and restore its systemd unit together with other application units.

After changing the gateway configuration, restart `qqbot-voice-tts.service`.
After changing the bot's shared environment files, restart `qqbot-koishi.service`.
Save language, voice style and other plugin settings in Console to hot reload them.
Use `curl -fsS http://127.0.0.1:5162/healthz` on km6 to inspect model health.

## CPU voice recognition

Production voice input also runs on km6. The reply plugin and the attachment
plugin call `http://127.0.0.1:5161/transcribe`; the service runs SenseVoice-Small
(int8, sherpa-onnx) and binds to loopback. It recognizes Chinese, English,
Japanese, Korean and Cantonese, and returns the detected language and emotion.

- Persistent Python environment and model: `/opt/qqbot/data/voice/asr-runtime`
  (`venv`, `models/sense-voice-2024-07-17/{model.int8.onnx,tokens.txt}`).
- Private service configuration: `/opt/qqbot/shared/.env.voice-asr`, owned by `qqbot`, mode `0600`; start from `config/voice-asr.server.example`.
- Bot endpoint and credential: `QQ_VOICE_ASR_BASE_URL=http://127.0.0.1:5161` and `QQ_VOICE_ASR_API_KEY`, using the same key as `VOICE_ASR_API_KEY`.

Create the environment with the TTS runtime's Python 3.12 and install
`docker/voice-asr/requirements.txt`. Download the model from the
`csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17` repository; km6
reaches it through `HF_ENDPOINT=https://hf-mirror.com` with `HF_HUB_DISABLE_XET=1`.

`qqbot-voice-asr.service` belongs to `qqbot.target`, waits for the model before
startup completes, and is capped at 1 GiB. A 3–7 second clip is transcribed in
about 0.1 seconds with roughly 400 MiB resident memory. Enable `inputEnabled` on
the voice plugin's Config page after the service is healthy. Transcripts reach the
model prefixed with `（语音）`, in the current turn and in history.

## CPU text embedding

The memory plugin embeds text through a local llama.cpp server running
Qwen3-Embedding-0.6B (Q8_0 GGUF). `qqbot-embedding.service` is a Quadlet
container that publishes `http://127.0.0.1:5163` on loopback only, limited to
4 CPUs and 1.5 GiB. A query takes about 30 ms; the container uses about 1 GiB
including the mapped model. Vectors are 1024-dimensional and unit-normalized.

- Pinned image, model URL and SHA-256: `deploy/embedding-runtime.json`.
- Model file: `/opt/qqbot/data/embedding/models/`, mounted read-only.
- Credential and endpoint: `/opt/qqbot/shared/.env.embedding`
  (`LLAMA_API_KEY`, `QQBOT_EMBEDDING_BASE_URL`), mode `0600`. The container and
  Koishi both load this file.

The installer provisions everything through `deploy/provision-embedding.sh`. It
creates the credential file once, pulls the pinned image when it is missing, and
downloads the model from huggingface.co when the file is missing or its checksum
differs. Downloads use the proxy variables in `.env.server`; a failed download
or checksum mismatch stops the deployment. The service belongs to
`qqbot.target`, reports ready only after `/health` succeeds, and Koishi starts
after it. The deploy verifier sends one authenticated embedding request.

To change the model, update the manifest and ship a release. Stored vectors
record their model and are re-embedded by the memory plugin.

## Cleanup release prerequisites

Before installing this release, stop Koishi, back up `/opt/qqbot/data/model-config.json`, and remove its top-level `migration` field and the `affinity.analysis` and `memory.extract` bindings. Keep all active bindings, connections, model profiles, and encrypted secrets. The installer validates the document against the shipped schema before activation.

Before installing the release that retires the natural-trigger decision model, stop Koishi, back up `/opt/qqbot/data/model-config.json`, and remove its `naturalTrigger.decision` binding. The installer removes the retired `modelDecision` field from the natural-trigger settings in `koishi.yml`.

Finish any active deployment transaction with its original installer before updating. New transactions use schema version 2 and retain application/database snapshot recovery and runtime ownership checks.

## Native ChatLuna and shared task workspace

ChatLuna uses fixed official npm releases, installed with `pnpm install --frozen-lockfile`. The installer links
`app/qqbot/data/chatluna` to `/opt/qqbot/data/chatluna`; Agent data survives
application replacement without a custom ChatLuna environment variable.

`qqbot-open-terminal.service` is a Quadlet-managed shared task container. It
uses the official `ghcr.io/open-webui/open-terminal` image, listens only on
`127.0.0.1:18890`, and persists `/home/user` under `data/open-terminal`.
Its memory, CPU and process limits are declared in `render-systemd.mjs`.
The installer creates `shared/.env.open-terminal` without printing its key;
Koishi and the container read this file. Never mount the bot's data or a
Podman/Docker socket into the task container.

`scripts/migrate-native-agent.mjs` converts retired Podman configuration to
native Open Terminal and disables native host execution. Existing configured
remote services are preserved. All QQ groups share the container's files.
Closing an Agent session preserves files. Old per-group volumes are preserved
and are not automatically merged into the shared workspace.

The first image pull can be large. A failed task service must be diagnosed with
`systemctl status qqbot-open-terminal.service` and its journal before enabling
workspace tasks. This service participates in `qqbot.target` start/stop/restart.

## Scheduled tasks

Scheduled tasks use the official ChatLuna Agent Trigger service and its console.
The model-runtime host starts the official Agent plugin after model platforms,
presets and the QQ connection are ready, so overdue tasks cannot race startup.
New conversational tasks use `execution.conversation.type: existing` with the
current native conversation ID, preserving that conversation's history and
persona. Task execution and delivery belong to ChatLuna; the interactive QQ
reply transport leaves native Trigger invocations intact.
Tasks select their source conversation model explicitly. Native
`outputMode: koishi-element` preserves mention elements in scheduled replies.

Configure the native `trigger` tool with authority 0 to let ordinary users
manage their own reminders. The native service checks ownership, principal and
bot/destination for users below authority 3. Keep authority 3 reserved for
administrators. Execution tools use an explicit allowlist; reminders need no
execution tools. Use `file_publish` for scheduled file delivery.

For the automation-table migration, back up SQLite and export pending rows
before deploying the release that removes the automation plugin. Invoke
`scripts/migrate-native-triggers.cjs` with the running Koishi context. Dry-run
first, then supply `apply: true` and a persistent journal path. It stages tasks
disabled and preserves source conversation, creator, destination, persona,
schedule and timezone before activation. Interrupted, unconfirmed creates
require inspection before resuming. Keep the source export and migration map
with the deployment backup; old tables are retained as historical records.

Acceptance must cover conversational creation, execution in the same history,
restart recovery, tools, ownership and QQ delivery. Recurring reminders use
`misfire: skip`; choose `fire_once` explicitly for tasks requiring catch-up.
