import asyncio
import os
import signal
import socket
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import httpx
import yaml
from fastapi import FastAPI, Header, HTTPException, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

try:
    import nltk
except Exception:  # pragma: no cover - upstream runtime should provide nltk
    nltk = None


def env_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    if raw is None:
        return default
    return int(raw)


def env_bool(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None:
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


UPSTREAM_ROOT = Path(os.getenv("VOICE_TTS_UPSTREAM_ROOT", "/opt/gpt-sovits"))
UPSTREAM_API_PATH = UPSTREAM_ROOT / "api_v2.py"
UPSTREAM_HOST = os.getenv("VOICE_TTS_INTERNAL_HOST", os.getenv("VOICE_TTS_UPSTREAM_HOST", "127.0.0.1"))
UPSTREAM_PORT = env_int("VOICE_TTS_INTERNAL_PORT", env_int("VOICE_TTS_UPSTREAM_PORT", 9880))
CONFIG_PATH = Path(os.getenv("VOICE_TTS_CONFIG_PATH", "/tmp/tts_infer.yaml"))
LAUNCH_TIMEOUT_SECONDS = env_int("VOICE_TTS_LAUNCH_TIMEOUT_SECONDS", 180)
REQUEST_TIMEOUT_SECONDS = env_int("VOICE_TTS_REQUEST_TIMEOUT_SECONDS", 180)
MAX_TEXT_CHARS = env_int("VOICE_TTS_MAX_TEXT_CHARS", 200)
RUNTIME_DEVICE = os.getenv("VOICE_TTS_DEVICE", "cpu").strip() or "cpu"
RUNTIME_IS_HALF = env_bool("VOICE_TTS_IS_HALF", False)
TEXT_LANG = os.getenv("VOICE_TTS_TEXT_LANG", "all_zh")
TEXT_LANG_BY_LANGUAGE = {"zh": "all_zh", "ja": "all_ja", "en": "en", "auto": "auto"}
TEXT_SPLIT_METHOD = os.getenv("VOICE_TTS_SPLIT_METHOD", os.getenv("VOICE_TTS_TEXT_SPLIT_METHOD", "cut5"))
MEDIA_FORMAT = os.getenv("VOICE_TTS_MEDIA_TYPE", os.getenv("VOICE_TTS_MEDIA_FORMAT", "wav"))
TTS_VERSION = os.getenv("VOICE_TTS_VERSION", "v2ProPlus")
TTS_BATCH_SIZE = env_int("VOICE_TTS_BATCH_SIZE", 1)
TTS_PARALLEL_INFER = os.getenv("VOICE_TTS_PARALLEL_INFER", "false").strip().lower() in {"1", "true", "yes", "on"}
NLTK_DATA_DIR = Path(os.getenv("NLTK_DATA", str(Path.home() / "nltk_data")))
REQUIRED_NLTK_RESOURCES = (
    ("taggers/averaged_perceptron_tagger", "averaged_perceptron_tagger"),
    ("taggers/averaged_perceptron_tagger_eng", "averaged_perceptron_tagger_eng"),
    ("corpora/cmudict", "cmudict"),
)

MODEL_ROOT = Path(os.getenv("VOICE_TTS_MODEL_ROOT", "/data/voice/tts/models"))
PRETRAINED_ROOT = Path(os.getenv("VOICE_TTS_PRETRAINED_ROOT", "/data/voice/tts/pretrained_models"))
REFERENCE_ROOT = Path(os.getenv("VOICE_TTS_REFERENCE_ROOT", "/data/voice/tts/references"))
UPSTREAM_PRETRAINED_ROOTS = [
    UPSTREAM_ROOT / "pretrained_models",
    UPSTREAM_ROOT / "GPT_SoVITS" / "pretrained_models",
]
GPT_WEIGHTS_PATH = Path(os.getenv("VOICE_TTS_GPT_WEIGHTS", str(MODEL_ROOT / "sakiko_v2pp-e15.ckpt")))
SOVITS_WEIGHTS_PATH = Path(os.getenv("VOICE_TTS_SOVITS_WEIGHTS", str(MODEL_ROOT / "sakiko_v2pp_e8_s520.pth")))
SV_WEIGHTS_PATH = PRETRAINED_ROOT / "sv" / "pretrained_eres2netv2w24s4ep4.ckpt"
BERT_BASE_PATH = Path(
    os.getenv(
        "VOICE_TTS_BERT_BASE",
        os.getenv("VOICE_TTS_BERT_BASE_PATH", str(PRETRAINED_ROOT / "chinese-roberta-wwm-ext-large")),
    )
)
CNHUBERT_BASE_PATH = Path(
    os.getenv(
        "VOICE_TTS_HUBERT_BASE",
        os.getenv("VOICE_TTS_CNHUBERT_BASE_PATH", str(PRETRAINED_ROOT / "chinese-hubert-base")),
    )
)
REFERENCE_AUDIO_LANGUAGE_PATH = Path(
    os.getenv("VOICE_TTS_REFERENCE_AUDIO_LANGUAGE_PATH", str(REFERENCE_ROOT / "reference_audio_language.txt"))
)
REFERENCE_TEXT_WHITE_PATH = Path(
    os.getenv("VOICE_TTS_PROMPT_TEXT_WHITE_FILE", str(REFERENCE_ROOT / "reference_text_white_sakiko.txt"))
)
REFERENCE_TEXT_BLACK_PATH = Path(
    os.getenv("VOICE_TTS_PROMPT_TEXT_BLACK_FILE", str(REFERENCE_ROOT / "reference_text_black_sakiko.txt"))
)

REFERENCE_LANGUAGE_MAP = {
    "1": "all_zh",
    "2": "en",
    "3": "all_ja",
    "4": "all_yue",
    "5": "all_ko",
    "6": "zh",
    "7": "ja",
    "8": "yue",
    "9": "ko",
    "10": "auto",
    "11": "auto_yue",
}


@dataclass(frozen=True)
class StyleConfig:
    ref_audio_path: Path
    prompt_text: str
    prompt_lang: str


def read_text_if_exists(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def resolve_prompt_lang(*env_names: str) -> str:
    for env_name in env_names:
        raw = os.getenv(env_name)
        if raw and raw.strip():
            return raw.strip()

    reference_language = read_text_if_exists(REFERENCE_AUDIO_LANGUAGE_PATH)
    if reference_language:
        return REFERENCE_LANGUAGE_MAP.get(reference_language, reference_language)

    return "all_ja"


def style_config(style: Literal["white", "black"]) -> StyleConfig:
    if style == "black":
        return StyleConfig(
            ref_audio_path=Path(
                os.getenv(
                    "VOICE_TTS_REF_BLACK",
                    os.getenv("VOICE_TTS_BLACK_REF_AUDIO", str(REFERENCE_ROOT / "black_sakiko.wav")),
                )
            ),
            prompt_text=(
                os.getenv("VOICE_TTS_PROMPT_TEXT_BLACK")
                or os.getenv("VOICE_TTS_BLACK_PROMPT_TEXT")
                or read_text_if_exists(REFERENCE_TEXT_BLACK_PATH)
            ),
            prompt_lang=resolve_prompt_lang("VOICE_TTS_PROMPT_LANG_BLACK", "VOICE_TTS_BLACK_PROMPT_LANG", "VOICE_TTS_PROMPT_LANG"),
        )
    return StyleConfig(
        ref_audio_path=Path(
            os.getenv(
                "VOICE_TTS_REF_WHITE",
                os.getenv("VOICE_TTS_WHITE_REF_AUDIO", str(REFERENCE_ROOT / "white_sakiko.wav")),
            )
        ),
        prompt_text=(
            os.getenv("VOICE_TTS_PROMPT_TEXT_WHITE")
            or os.getenv("VOICE_TTS_WHITE_PROMPT_TEXT")
            or read_text_if_exists(REFERENCE_TEXT_WHITE_PATH)
        ),
        prompt_lang=resolve_prompt_lang("VOICE_TTS_PROMPT_LANG_WHITE", "VOICE_TTS_WHITE_PROMPT_LANG", "VOICE_TTS_PROMPT_LANG"),
    )


def required_paths() -> list[Path]:
    return [
        UPSTREAM_API_PATH,
        GPT_WEIGHTS_PATH,
        SOVITS_WEIGHTS_PATH,
        SV_WEIGHTS_PATH,
        BERT_BASE_PATH,
        CNHUBERT_BASE_PATH,
        style_config("white").ref_audio_path,
        style_config("black").ref_audio_path,
    ]


def path_is_ready(path: Path) -> bool:
    try:
        return path.exists()
    except OSError:
        return False


def missing_paths() -> list[str]:
    return [str(path) for path in required_paths() if not path_is_ready(path)]


def ensure_upstream_pretrained_links() -> None:
    if not path_is_ready(PRETRAINED_ROOT):
        return

    for upstream_root in UPSTREAM_PRETRAINED_ROOTS:
        upstream_root.mkdir(parents=True, exist_ok=True)
        for source_path in PRETRAINED_ROOT.iterdir():
            target_path = upstream_root / source_path.name
            if target_path.exists() or target_path.is_symlink():
                continue
            target_path.symlink_to(source_path, target_is_directory=source_path.is_dir())


def write_upstream_config() -> None:
    CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "custom": {
            "device": RUNTIME_DEVICE,
            "is_half": RUNTIME_IS_HALF,
            "version": TTS_VERSION,
            "t2s_weights_path": str(GPT_WEIGHTS_PATH),
            "vits_weights_path": str(SOVITS_WEIGHTS_PATH),
            "bert_base_path": str(BERT_BASE_PATH),
            "cnhuhbert_base_path": str(CNHUBERT_BASE_PATH),
        }
    }
    with CONFIG_PATH.open("w", encoding="utf-8") as handle:
        yaml.safe_dump(payload, handle, allow_unicode=True, sort_keys=False)


def wait_for_port(host: str, port: int, timeout_seconds: int) -> bool:
    deadline = time.time() + timeout_seconds
    while time.time() < deadline:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.settimeout(1)
            if probe.connect_ex((host, port)) == 0:
                return True
        time.sleep(1)
    return False


class UpstreamProcess:
    def __init__(self) -> None:
        self.process: subprocess.Popen[str] | None = None
        self.last_error: str | None = None

    @property
    def running(self) -> bool:
        return self.process is not None and self.process.poll() is None

    def ensure_running(self) -> None:
        if self.running:
            return

        unresolved = missing_paths()
        if unresolved:
            self.last_error = "missing required assets: " + ", ".join(unresolved)
            return

        ensure_upstream_pretrained_links()
        write_upstream_config()
        self.process = subprocess.Popen(
            [
                sys.executable,
                str(Path(__file__).with_name('upstream.py')),
                "-a",
                UPSTREAM_HOST,
                "-p",
                str(UPSTREAM_PORT),
                "-c",
                str(CONFIG_PATH),
            ],
            cwd=str(UPSTREAM_ROOT),
            env={**os.environ, 'VOICE_TTS_UPSTREAM_ROOT': str(UPSTREAM_ROOT)},
        )

        if not wait_for_port(UPSTREAM_HOST, UPSTREAM_PORT, LAUNCH_TIMEOUT_SECONDS):
            self.last_error = "upstream api_v2.py did not become ready in time"
            self.stop()
            return

        self.last_error = None

    def stop(self) -> None:
        if self.process is None:
            return
        if self.process.poll() is None:
            self.process.send_signal(signal.SIGTERM)
            try:
                self.process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=5)
        self.process = None


class SynthesizeRequest(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_TEXT_CHARS)
    speaker: Literal["sakiko"] = "sakiko"
    style: Literal["white", "black"] = "white"
    language: Literal["zh", "ja", "en", "auto"] | None = None
    format: Literal["wav"] = MEDIA_FORMAT


API_KEY = os.getenv("VOICE_TTS_API_KEY", "").strip()


def require_api_key(authorization: str | None) -> None:
    if not API_KEY:
        return
    if authorization != f"Bearer {API_KEY}":
        raise HTTPException(status_code=401, detail="invalid authorization")


APP = FastAPI(title="qqbot-voice-tts", version="0.1.0")
PROCESS = UpstreamProcess()
SYNTH_LOCK = asyncio.Lock()
NLTK_RESOURCE_ERROR: str | None = None


def ensure_nltk_resources() -> None:
    global NLTK_RESOURCE_ERROR

    if nltk is None:
        NLTK_RESOURCE_ERROR = "python package nltk is unavailable"
        raise RuntimeError(NLTK_RESOURCE_ERROR)

    NLTK_DATA_DIR.mkdir(parents=True, exist_ok=True)

    for resource_path, package_name in REQUIRED_NLTK_RESOURCES:
        try:
            nltk.data.find(resource_path)
            continue
        except LookupError:
            pass

        downloaded = nltk.download(package_name, download_dir=str(NLTK_DATA_DIR), quiet=True)
        if not downloaded:
            NLTK_RESOURCE_ERROR = f"failed to download nltk resource: {package_name}"
            raise RuntimeError(NLTK_RESOURCE_ERROR)

        try:
            nltk.data.find(resource_path)
        except LookupError as exc:
            NLTK_RESOURCE_ERROR = f"nltk resource still missing after download: {package_name}"
            raise RuntimeError(NLTK_RESOURCE_ERROR) from exc

    NLTK_RESOURCE_ERROR = None


@APP.on_event("startup")
async def startup() -> None:
    await asyncio.to_thread(PROCESS.ensure_running)


@APP.on_event("shutdown")
async def shutdown() -> None:
    await asyncio.to_thread(PROCESS.stop)


@APP.get("/healthz")
async def healthz() -> Response:
    await asyncio.to_thread(PROCESS.ensure_running)
    payload = {
        "status": "ok" if PROCESS.running else "degraded",
        "running": PROCESS.running,
        "upstreamHost": UPSTREAM_HOST,
        "upstreamPort": UPSTREAM_PORT,
        "configPath": str(CONFIG_PATH),
        "lastError": PROCESS.last_error,
        "nltkError": NLTK_RESOURCE_ERROR,
        "device": RUNTIME_DEVICE,
        "isHalf": RUNTIME_IS_HALF,
    }
    if PROCESS.running:
        return JSONResponse(payload)
    return JSONResponse(payload, status_code=503)


@APP.post("/synthesize")
async def synthesize(request: SynthesizeRequest, authorization: str | None = Header(default=None)) -> Response:
    require_api_key(authorization)
    if request.speaker != "sakiko":
        raise HTTPException(status_code=400, detail="unsupported speaker")
    if len(request.text.strip()) > MAX_TEXT_CHARS:
        raise HTTPException(status_code=413, detail="text too long")

    try:
        await asyncio.to_thread(ensure_nltk_resources)
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    await asyncio.to_thread(PROCESS.ensure_running)
    if not PROCESS.running:
        raise HTTPException(status_code=503, detail=PROCESS.last_error or "tts upstream unavailable")

    style = style_config(request.style)
    payload = {
        "text": request.text.strip(),
        "text_lang": TEXT_LANG_BY_LANGUAGE[request.language] if request.language else TEXT_LANG,
        "ref_audio_path": str(style.ref_audio_path),
        "prompt_text": style.prompt_text,
        "prompt_lang": style.prompt_lang,
        "text_split_method": TEXT_SPLIT_METHOD,
        "batch_size": TTS_BATCH_SIZE,
        "parallel_infer": TTS_PARALLEL_INFER,
        "streaming_mode": False,
        "media_type": request.format,
    }

    timeout = httpx.Timeout(REQUEST_TIMEOUT_SECONDS, connect=10.0)
    async with SYNTH_LOCK:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.post(f"http://{UPSTREAM_HOST}:{UPSTREAM_PORT}/tts", json=payload)

    if response.status_code != 200:
        detail = response.text.strip() or "tts upstream request failed"
        raise HTTPException(status_code=502, detail=detail[:500])

    return Response(content=response.content, media_type=f"audio/{request.format}")
