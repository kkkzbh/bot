#!/usr/bin/env bash
# Provision the local embedding service: credential file, pinned image and verified model.
# Network access goes through the proxy variables exported by the caller (.env.server).
set -euo pipefail

MANIFEST="$1"
DATA_DIR="$2"
SHARED_DIR="$3"

field() { node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); console.log(process.argv[2].split(".").reduce((v, k) => v[k], m));' "${MANIFEST}" "$1"; }

IMAGE="$(field image)"
MODEL_FILE="$(field model.file)"
MODEL_URL="$(field model.url)"
MODEL_SHA256="$(field model.sha256)"
PORT="$(field port)"
MODEL_DIR="${DATA_DIR}/embedding/models"
MODEL_PATH="${MODEL_DIR}/${MODEL_FILE}"
ENV_FILE="${SHARED_DIR}/.env.embedding"

if [[ ! -f "${ENV_FILE}" ]]; then
  (umask 077; printf 'LLAMA_API_KEY=%s\nQQBOT_EMBEDDING_BASE_URL=http://127.0.0.1:%s\n' "$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')" "${PORT}" > "${ENV_FILE}")
fi

if ! podman image exists "${IMAGE}"; then
  echo "[embedding] pulling ${IMAGE}"
  podman pull -q "${IMAGE}" >/dev/null || { echo "[embedding] image pull failed: ${IMAGE}" >&2; exit 1; }
fi

install -d -m 755 "${MODEL_DIR}"
if [[ -f "${MODEL_PATH}" ]] && echo "${MODEL_SHA256}  ${MODEL_PATH}" | sha256sum -c --status; then
  exit 0
fi

echo "[embedding] downloading ${MODEL_FILE}"
PARTIAL="${MODEL_PATH}.partial"
if ! curl -fsSL --retry 3 --connect-timeout 20 -o "${PARTIAL}" "${MODEL_URL}"; then
  rm -f "${PARTIAL}"
  echo "[embedding] model download failed: ${MODEL_URL}" >&2
  exit 1
fi
if ! echo "${MODEL_SHA256}  ${PARTIAL}" | sha256sum -c --status; then
  actual="$(sha256sum "${PARTIAL}" | cut -d' ' -f1)"
  rm -f "${PARTIAL}"
  echo "[embedding] model checksum mismatch: expected ${MODEL_SHA256}, got ${actual}" >&2
  exit 1
fi
mv -f "${PARTIAL}" "${MODEL_PATH}"
