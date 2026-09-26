import os
import shutil
import subprocess
import tempfile
import wave
from pathlib import Path

import numpy as np
import sherpa_onnx
from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile


APP = FastAPI(title="qqbot-voice-asr", version="0.2.0")
MODEL_DIR = Path(os.getenv("VOICE_ASR_MODEL_DIR", "/data/voice/asr/sense-voice"))
NUM_THREADS = int(os.getenv("VOICE_ASR_NUM_THREADS", "4"))
API_KEY = os.getenv("VOICE_ASR_API_KEY", "").strip()
MAX_DURATION_SECONDS = int(os.getenv("VOICE_ASR_MAX_SECONDS", "60"))
SAMPLE_RATE = 16000
SUPPORTED_LANGUAGES = {"zh", "en", "ja", "ko", "yue"}

_recognizer: sherpa_onnx.OfflineRecognizer | None = None
_load_error: str | None = None


def load_recognizer() -> sherpa_onnx.OfflineRecognizer:
    global _recognizer, _load_error
    if _recognizer is None:
        try:
            _recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
                model=str(MODEL_DIR / "model.int8.onnx"),
                tokens=str(MODEL_DIR / "tokens.txt"),
                num_threads=NUM_THREADS,
                language="auto",
                use_itn=True,
            )
            _load_error = None
        except Exception as error:
            _load_error = str(error)
            raise
    return _recognizer


def strip_tag(value: str) -> str:
    return value.strip().removeprefix("<|").removesuffix("|>").lower()


def ffmpeg_transcode_to_wav(source_path: Path, target_path: Path) -> None:
    command = [
        "ffmpeg",
        "-nostdin",
        "-y",
        "-i",
        str(source_path),
        "-ac",
        "1",
        "-ar",
        str(SAMPLE_RATE),
        "-sample_fmt",
        "s16",
        str(target_path),
    ]
    completed = subprocess.run(command, capture_output=True, text=True, check=False)
    if completed.returncode != 0:
        raise HTTPException(status_code=400, detail="invalid audio payload")


def read_samples(wav_path: Path) -> np.ndarray:
    with wave.open(str(wav_path), "rb") as reader:
        frames = reader.readframes(reader.getnframes())
    return np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768


def require_api_key(authorization: str | None) -> None:
    if not API_KEY:
        return
    if authorization != f"Bearer {API_KEY}":
        raise HTTPException(status_code=401, detail="invalid authorization")


@APP.on_event("startup")
async def startup() -> None:
    load_recognizer()


@APP.get("/healthz")
async def healthz() -> dict[str, object]:
    return {
        "status": "ok" if _recognizer is not None else "degraded",
        "model": "sense-voice-small-int8",
        "modelDir": str(MODEL_DIR),
        "threads": NUM_THREADS,
        "maxSeconds": MAX_DURATION_SECONDS,
        "modelLoaded": _recognizer is not None,
        "lastError": _load_error,
    }


@APP.post("/transcribe")
async def transcribe(
    file: UploadFile = File(...),
    language: str | None = Form(default=None),
    authorization: str | None = Header(default=None),
) -> dict[str, object]:
    require_api_key(authorization)
    suffix = Path(file.filename or "audio.bin").suffix or ".bin"
    with tempfile.TemporaryDirectory(prefix="qqbot-asr-") as temp_dir:
        temp_root = Path(temp_dir)
        source_path = temp_root / f"input{suffix}"
        wav_path = temp_root / "normalized.wav"

        with source_path.open("wb") as handle:
            shutil.copyfileobj(file.file, handle)

        if source_path.stat().st_size == 0:
            raise HTTPException(status_code=400, detail="empty audio payload")

        ffmpeg_transcode_to_wav(source_path, wav_path)
        samples = read_samples(wav_path)

    duration_ms = round(len(samples) / SAMPLE_RATE * 1000)
    if duration_ms > MAX_DURATION_SECONDS * 1000:
        raise HTTPException(status_code=413, detail="audio too long")

    recognizer = load_recognizer()
    stream = recognizer.create_stream()
    stream.accept_waveform(SAMPLE_RATE, samples)
    recognizer.decode_stream(stream)
    result = stream.result
    text = result.text.strip()
    if not text:
        raise HTTPException(status_code=422, detail="empty transcript")

    detected_language = strip_tag(result.lang)
    requested_language = (language or "").strip().lower()
    return {
        "text": text,
        "language": detected_language or requested_language or None,
        "emotion": strip_tag(result.emotion) or None,
        "event": strip_tag(result.event) or None,
        "durationMs": duration_ms,
    }
