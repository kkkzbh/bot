#!/bin/sh
# Container entrypoint for PMHQ. The image's /startup.sh has no signal handlers, so a
# container stop never reached QQ and podman killed it after the stop timeout. This
# wrapper forwards the stop to QQ's main process and waits for it to exit on its own.
set -u
# Overridable so tests never signal a QQ client running on the host.
qq_process=${PMHQ_QQ_PROCESS_NAME:-qq}

"${PMHQ_STARTUP_SCRIPT:-/startup.sh}" &
startup_pid=$!

# A reaped process has no /proc entry; an unreaped one shows state Z.
process_running() {
  [ -r "/proc/$1/stat" ] || return 1
  read -r _pid _comm state _rest < "/proc/$1/stat" || return 1
  [ "$state" != Z ]
}

shutdown() {
  trap '' TERM INT
  started_at=$(date +%s)
  qq_pid=$(pgrep -x "$qq_process" | sort -n | head -n 1 || true)
  if [ -n "$qq_pid" ]; then
    echo "$(date): stop requested; sending SIGTERM to QQ (PID $qq_pid)."
    kill -TERM "$qq_pid" 2>/dev/null || true
    while process_running "$qq_pid"; do sleep 0.2; done
    echo "$(date): QQ exited after $(( $(date +%s) - started_at ))s."
  else
    echo "$(date): stop requested; QQ is not running."
  fi
  kill -TERM "$startup_pid" 2>/dev/null || true
  pkill -TERM -x Xvfb 2>/dev/null || true
  exit 0
}

trap shutdown TERM INT
wait "$startup_pid"
exit $?
