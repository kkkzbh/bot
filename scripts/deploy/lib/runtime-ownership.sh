#!/usr/bin/env bash
# Sourced by the installer after the stack is stopped and snapshots are complete.

adopt_runtime_data_ownership() {
  local DATA_DIR="$1"
  chown qqbot:qqbot "${DATA_DIR}" "${DATA_DIR}/qqbot-home"
  local runtime_path
  while IFS= read -r -d '' runtime_path; do
    chown -R qqbot:qqbot "${runtime_path}"
  done < <(
    find "${DATA_DIR}" -mindepth 1 -maxdepth 1 \
      ! -path "${DATA_DIR}/qqbot-home" -print0
  )
}

prepare_model_auth_runtime_ownership() {
  local SHARED_DIR="$1"
  local auth_dir="${SHARED_DIR}/model-auth"
  install -d -o qqbot -g qqbot -m 700 "${auth_dir}"
  local auth_name
  for auth_name in codex-chatgpt.oauth.json codex-release-metadata.json github-copilot.oauth.json github-copilot.session.json codex-oauth.bridge-secret github-copilot.bridge-secret; do
    if [[ -e "${SHARED_DIR}/${auth_name}" ]]; then
      if [[ -L "${SHARED_DIR}/${auth_name}" || ! -f "${SHARED_DIR}/${auth_name}" || -e "${auth_dir}/${auth_name}" ]]; then
        echo "[installer] ambiguous model auth migration: ${auth_name}" >&2
        return 1
      fi
      mv "${SHARED_DIR}/${auth_name}" "${auth_dir}/${auth_name}"
    fi
  done
  local state_name
  local state_path
  local secret_name
  local secret_path
  for state_name in \
    codex-chatgpt.oauth.json \
    codex-release-metadata.json \
    github-copilot.oauth.json \
    github-copilot.session.json; do
    state_path="${auth_dir}/${state_name}"
    if [[ -L "${state_path}" ]]; then
      echo "[installer] model auth runtime state must not be a symbolic link: ${state_path}" >&2
      return 1
    fi
    if [[ ! -e "${state_path}" ]]; then
      continue
    fi
    if [[ ! -f "${state_path}" ]]; then
      echo "[installer] model auth runtime state must be a regular file: ${state_path}" >&2
      return 1
    fi
    chown qqbot:qqbot "${state_path}"
    chmod 600 "${state_path}"
  done

  find "${auth_dir}" -maxdepth 1 -type f \( \
    -name 'codex-chatgpt.oauth.json.tmp.*' -o \
    -name 'codex-release-metadata.json.tmp.*' -o \
    -name 'github-copilot.oauth.json.tmp.*' -o \
    -name 'github-copilot.session.json.tmp.*' \
  \) -delete

  for secret_name in \
    codex-oauth.bridge-secret \
    github-copilot.bridge-secret; do
    secret_path="${auth_dir}/${secret_name}"
    if [[ -L "${secret_path}" ]]; then
      echo "[installer] model auth bridge secret must not be a symbolic link: ${secret_path}" >&2
      return 1
    fi
    if [[ ! -e "${secret_path}" ]]; then
      continue
    fi
    if [[ ! -f "${secret_path}" ]]; then
      echo "[installer] model auth bridge secret must be a regular file: ${secret_path}" >&2
      return 1
    fi
    chown root:qqbot "${secret_path}"
    chmod 640 "${secret_path}"
  done
}

prepare_koishi_kek_ownership() {
  local DATA_DIR="$1" SHARED_DIR="$2" ENV_SERVER="$3" ENV_RUNTIME="$4"
  (
    set -a
    # shellcheck disable=SC1090
    . "${ENV_SERVER}"
    # shellcheck disable=SC1090
    . "${ENV_RUNTIME}"
    set +a

    local variable
    local configured_path
    local resolved_path
    local parent_dir
    for variable in \
      QQBOT_MODEL_CONFIG_KEK_PATH \
      HBU_JW_CREDENTIAL_KEK_PATH \
      CHAOXING_CREDENTIAL_KEK_PATH \
      CAMPUS_AUTH_CREDENTIAL_KEK_PATH \
      GENSHIN_CREDENTIAL_KEK_PATH \
      NTE_CREDENTIAL_KEK_PATH; do
      configured_path="${!variable:-}"
      if [[ -z "${configured_path}" || "${configured_path}" != /* ]]; then
        echo "[installer] ${variable} must be an absolute managed path" >&2
        exit 2
      fi
      resolved_path="$(realpath -m -- "${configured_path}")"
      if [[ "${resolved_path}" != "${configured_path}" ]]; then
        echo "[installer] ${variable} must be normalized: ${configured_path}" >&2
        exit 2
      fi
      case "${resolved_path}" in
        "${DATA_DIR}/"*|"${SHARED_DIR}/"*) ;;
        *) echo "[installer] ${variable} is outside the managed runtime roots" >&2; exit 2 ;;
      esac

      parent_dir="$(dirname -- "${resolved_path}")"
      if [[ "${parent_dir}" != "${SHARED_DIR}" ]]; then
        install -d -o qqbot -g qqbot -m 700 "${parent_dir}"
      fi
      if [[ -e "${resolved_path}" || -L "${resolved_path}" ]]; then
        if [[ ! -f "${resolved_path}" || -L "${resolved_path}" ]]; then
          echo "[installer] ${variable} must name a regular file" >&2
          exit 2
        fi
        chown qqbot:qqbot "${resolved_path}"
        chmod 600 "${resolved_path}"
      elif [[ "${variable}" == "QQBOT_MODEL_CONFIG_KEK_PATH" ]]; then
        echo "[installer] model config KEK is missing: ${resolved_path}" >&2
        exit 2
      fi
    done
  )
}

prepare_runtime_ownership() {
  local DATA_DIR="$1" SHARED_DIR="$2" ENV_SERVER="$3" ENV_RUNTIME="$4"
  adopt_runtime_data_ownership "${DATA_DIR}"
  chgrp -R qqbot "${SHARED_DIR}"
  find "${SHARED_DIR}" -type f -exec chmod g+r {} +
  install -d -o qqbot -g qqbot -m 700 "${SHARED_DIR}/backup"
  local runtime_env
  for runtime_env in "${ENV_RUNTIME}" "${SHARED_DIR}/.env.voice-tts" "${SHARED_DIR}/.env.voice-asr" "${SHARED_DIR}/.env.embedding"; do
    if [[ -f "${runtime_env}" ]]; then
      chown qqbot:qqbot "${runtime_env}"
      chmod 600 "${runtime_env}"
    fi
  done
  chown root:qqbot "${SHARED_DIR}"
  chmod 1770 "${SHARED_DIR}"
  chown -R root:root "${SHARED_DIR}/hbu"
  chmod 700 "${SHARED_DIR}/hbu"
  find "${SHARED_DIR}/hbu" -type f -exec chmod 600 {} +
  chmod 700 "${DATA_DIR}/hbu" "${DATA_DIR}/hbu/webvpn" "${DATA_DIR}/hbu/sms"
  prepare_model_auth_runtime_ownership "${SHARED_DIR}"
  prepare_koishi_kek_ownership "${DATA_DIR}" "${SHARED_DIR}" "${ENV_SERVER}" "${ENV_RUNTIME}"
}
