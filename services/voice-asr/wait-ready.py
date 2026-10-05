"""Make systemd startup wait for the recognition model to become ready."""
import json
import os
import time
import urllib.error
import urllib.request

url = f"http://{os.environ['VOICE_ASR_HOST']}:{os.environ['VOICE_ASR_PORT']}/healthz"
deadline = time.monotonic() + int(os.environ.get('VOICE_ASR_LAUNCH_TIMEOUT_SECONDS', '60'))
last_error = 'service has not started'
while time.monotonic() < deadline:
    try:
        with urllib.request.urlopen(url, timeout=2) as response:
            payload = json.load(response)
        if payload['status'] == 'ok' and payload['modelLoaded']:
            print(f"ASR ready: model={payload['model']} threads={payload['threads']}")
            break
        last_error = payload.get('lastError') or payload['status']
    except (OSError, urllib.error.URLError) as error:
        last_error = str(error)
    time.sleep(1)
else:
    raise SystemExit(f'ASR startup timed out: {last_error}')
