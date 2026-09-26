"""Make systemd startup wait for the gateway and model to become ready."""
import json
import os
import time
import urllib.error
import urllib.request

url = f"http://{os.environ['VOICE_TTS_HOST']}:{os.environ['VOICE_TTS_PORT']}/healthz"
deadline = time.monotonic() + int(os.environ['VOICE_TTS_LAUNCH_TIMEOUT_SECONDS'])
last_error = 'gateway has not started'
while time.monotonic() < deadline:
    try:
        with urllib.request.urlopen(url, timeout=2) as response:
            payload = json.load(response)
        if payload['status'] == 'ok' and payload['running']:
            print(f"TTS ready: device={payload['device']} isHalf={payload['isHalf']}")
            break
        last_error = payload.get('lastError') or payload['status']
    except (OSError, urllib.error.URLError) as error:
        last_error = str(error)
    time.sleep(1)
else:
    raise SystemExit(f'TTS startup timed out: {last_error}')
