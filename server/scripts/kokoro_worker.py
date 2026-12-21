#!/usr/bin/env python3
"""
AI News Studio — Persistent Kokoro-82M local TTS worker (JSON-lines over stdin/stdout).

Protocol (one JSON object per line):
  Request:  {"id": "1", "text": "Bonjour...", "voice": "ff_siwis", "lang_code": "f", "speed": 1.0}
  Ping:     {"id": "0", "cmd": "ping"}
  Shutdown: {"id": "9", "cmd": "shutdown"}
  Response: {"id": "1", "ok": true, "path": "<tmp wav>", "duration": 2.34, "sampleRate": 24000}
            {"id": "1", "ok": false, "error": "...", "kind": "missing_module|espeak|crash|invalid_input"}

Real protocol stdout is reserved strictly for JSON-lines; PyTorch/HF/misaki output is
redirected to stderr. Does not modify or depend on any external synthetiser.py script.
"""

from __future__ import annotations

import contextlib
import ctypes
import json
import os
import shutil
import sys
import tempfile
import wave
from pathlib import Path
from typing import Dict, Optional, Tuple

# Default strictly to offline local Hugging Face cache unless caller explicitly overrides
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("PYTHONUTF8", "1")

# Preserve real stdout exclusively for JSON-lines protocol messages
_PROTOCOL_OUT = sys.stdout
_ESPEAK_STATE: Dict[str, Optional[str]] = {"lib": None, "data": None}
_PIPELINES: Dict[str, object] = {}


def _emit(payload: dict) -> None:
    _PROTOCOL_OUT.write(json.dumps(payload, ensure_ascii=False) + "\n")
    _PROTOCOL_OUT.flush()


def _log(msg: str) -> None:
    sys.stderr.write(f"[kokoro_worker] {msg}\n")
    sys.stderr.flush()


def _locate_windows_espeak() -> Tuple[Optional[str], Optional[str]]:
    """Locate libespeak-ng.dll and its sibling espeak-ng-data directory."""
    lib_candidates = []
    data_candidates = []

    env_lib = os.environ.get("PHONEMIZER_ESPEAK_LIBRARY", "").strip()
    if env_lib:
        lib_candidates.append(Path(env_lib))
    env_lib_alt = os.environ.get("ESPEAK_NG_LIBRARY", "").strip()
    if env_lib_alt:
        lib_candidates.append(Path(env_lib_alt))
    env_dir = os.environ.get("ESPEAK_NG_DIR", "").strip()
    if env_dir:
        base = Path(env_dir)
        lib_candidates.append(base / "libespeak-ng.dll")
        data_candidates.append(base / "espeak-ng-data")
    env_data = os.environ.get("PHONEMIZER_ESPEAK_PATH", "").strip()
    if env_data:
        data_candidates.append(Path(env_data))

    if os.name == "nt":
        for root_env in ("ProgramFiles", "ProgramFiles(x86)"):
            root = os.environ.get(root_env, "").strip()
            if root:
                base = Path(root) / "eSpeak NG"
                lib_candidates.append(base / "libespeak-ng.dll")
                data_candidates.append(base / "espeak-ng-data")
        which_bin = shutil.which("espeak-ng")
        if which_bin:
            base = Path(which_bin).resolve().parent
            lib_candidates.append(base / "libespeak-ng.dll")
            data_candidates.append(base / "espeak-ng-data")

    found_lib: Optional[str] = None
    for cand in lib_candidates:
        if cand and cand.is_file():
            found_lib = str(cand)
            sibling_data = cand.parent / "espeak-ng-data"
            if sibling_data.is_dir():
                data_candidates.insert(0, sibling_data)
            break

    found_data: Optional[str] = None
    for cand in data_candidates:
        if cand and cand.is_dir():
            found_data = str(cand)
            break

    return found_lib, found_data


def _apply_espeak_wrapper(lib_path: Optional[str], data_path: Optional[str]) -> None:
    if not lib_path and not data_path:
        return
    try:
        from phonemizer.backend.espeak.wrapper import EspeakWrapper  # type: ignore

        if lib_path and hasattr(EspeakWrapper, "set_library"):
            EspeakWrapper.set_library(lib_path)
        if data_path and hasattr(EspeakWrapper, "set_data_path"):
            EspeakWrapper.set_data_path(data_path)
    except Exception as exc:
        _log(f"EspeakWrapper config skipped: {exc}")


def preparer_espeak() -> Tuple[Optional[str], Optional[str]]:
    """
    Locate and bind eSpeak NG BEFORE importing kokoro/misaki/phonemizer.
    Mirrors the Windows eSpeak NG contract cleanly without modifying external scripts.
    """
    lib_path, data_path = _locate_windows_espeak()
    if lib_path:
        os.environ["PHONEMIZER_ESPEAK_LIBRARY"] = lib_path
        if os.name == "nt":
            try:
                ctypes.CDLL(lib_path)
            except Exception as exc:
                _log(f"ctypes.CDLL preload warning for eSpeak NG: {exc}")
    if data_path:
        os.environ["PHONEMIZER_ESPEAK_PATH"] = data_path
    _ESPEAK_STATE["lib"] = lib_path
    _ESPEAK_STATE["data"] = data_path
    _apply_espeak_wrapper(lib_path, data_path)
    return lib_path, data_path


def reposer_espeak() -> None:
    """
    Re-apply eSpeak NG library & data path after importing kokoro and creating KPipeline,
    because misaki may override EspeakWrapper with espeakng-loader.
    """
    lib_path = _ESPEAK_STATE.get("lib")
    data_path = _ESPEAK_STATE.get("data")
    if lib_path:
        os.environ["PHONEMIZER_ESPEAK_LIBRARY"] = lib_path
    if data_path:
        os.environ["PHONEMIZER_ESPEAK_PATH"] = data_path
    _apply_espeak_wrapper(lib_path, data_path)


def _get_or_create_pipeline(lang_code: str):
    if lang_code in _PIPELINES:
        return _PIPELINES[lang_code]

    preparer_espeak()
    with contextlib.redirect_stdout(sys.stderr):
        from kokoro import KPipeline  # type: ignore

        reposer_espeak()
        pipeline = KPipeline(
            lang_code=lang_code,
            repo_id="hexgrad/Kokoro-82M",
            device="cpu",
        )
        reposer_espeak()

    _PIPELINES[lang_code] = pipeline
    return pipeline


def _classify_error_kind(exc: BaseException) -> str:
    text = f"{type(exc).__name__}: {exc}"
    if isinstance(exc, ModuleNotFoundError) and "kokoro" in text.lower():
        return "missing_module"
    if isinstance(exc, ImportError) and "kokoro" in text.lower():
        return "missing_module"
    if "espeak" in text.lower():
        return "espeak"
    return "crash"


def _synthesize_to_temp_wav(
    text: str,
    voice: str,
    lang_code: str,
    speed: float,
) -> Tuple[str, float, int]:
    import numpy as np  # type: ignore

    pipeline = _get_or_create_pipeline(lang_code)
    sample_rate = 24000
    chunks = []
    with contextlib.redirect_stdout(sys.stderr):
        for _, _, audio in pipeline(text, voice=voice, speed=speed):
            if audio is None:
                continue
            arr = np.asarray(audio, dtype=np.float32)
            if arr.size > 0:
                chunks.append(arr)

    if not chunks:
        raise RuntimeError("Kokoro pipeline returned no audio samples.")

    pcm = np.clip(np.concatenate(chunks), -1.0, 1.0)
    int16 = (pcm * 32767.0).astype(np.int16)
    duration_sec = round(float(int16.size) / float(sample_rate), 3)

    fd, wav_path = tempfile.mkstemp(prefix="ainews-kokoro-", suffix=".wav")
    os.close(fd)
    try:
        with wave.open(wav_path, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sample_rate)
            wf.writeframes(int16.tobytes())
    except Exception:
        try:
            os.remove(wav_path)
        except OSError:
            pass
        raise

    return wav_path, duration_sec, sample_rate


def main() -> None:
    # Ensure stdin reads UTF-8 cleanly even on Windows codepages
    try:
        sys.stdin.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except Exception:
        pass

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = None
        try:
            payload = json.loads(line)
            if not isinstance(payload, dict):
                _emit({"ok": False, "error": "Invalid request payload", "kind": "invalid_input"})
                continue
            req_id = payload.get("id")
            cmd = str(payload.get("cmd") or "").strip().lower()
            if cmd == "ping":
                _emit({"id": req_id, "ok": True, "ready": True, "loadedLangs": list(_PIPELINES.keys())})
                continue
            if cmd == "shutdown":
                _emit({"id": req_id, "ok": True, "shutdown": True})
                return

            text = str(payload.get("text") or "").strip()
            voice = str(payload.get("voice") or "ff_siwis").strip() or "ff_siwis"
            lang_code = str(payload.get("lang_code") or "f").strip() or "f"
            raw_speed = payload.get("speed", 1.0)
            try:
                speed = float(raw_speed)
                if not (0.5 <= speed <= 2.0):
                    speed = 1.0
            except (TypeError, ValueError):
                speed = 1.0

            if not text:
                _emit({"id": req_id, "ok": False, "error": "Empty text", "kind": "invalid_input"})
                continue

            wav_path, duration_sec, sample_rate = _synthesize_to_temp_wav(
                text=text,
                voice=voice,
                lang_code=lang_code,
                speed=speed,
            )
            _emit(
                {
                    "id": req_id,
                    "ok": True,
                    "path": wav_path,
                    "duration": duration_sec,
                    "sampleRate": sample_rate,
                }
            )
        except Exception as exc:
            kind = _classify_error_kind(exc)
            err_text = f"{type(exc).__name__}: {exc}".strip()
            if len(err_text) > 400:
                err_text = err_text[:400]
            _emit({"id": req_id, "ok": False, "error": err_text, "kind": kind})


if __name__ == "__main__":
    main()
