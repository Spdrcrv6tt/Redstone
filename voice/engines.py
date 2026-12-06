"""Speech models for Live voice, all on the CPU (the GPU belongs to the chat model).

- Silero VAD: is this 32 ms frame speech?
- Parakeet TDT 0.6B v3 (sherpa-onnx, int8): speech to punctuated, cased text.
- Smart Turn v3.2: does this audio sound like the end of a turn (intonation, trailing off)?
- Pocket TTS (Kyutai): streaming neural voice.
"""
from __future__ import annotations

import os
import threading
import time
from pathlib import Path
from typing import Iterator

import numpy as np

MODELS = Path(os.environ.get("REDSTONE_VOICE_MODELS", r"D:\OLLAMA_HOST\voice-models"))
SR = 16_000
FRAME = 512  # Silero's frame at 16 kHz: 32 ms


def log(*parts: object) -> None:
    print(time.strftime("%H:%M:%S"), *parts, flush=True)


class Vad:
    """Silero VAD v6 (ONNX). Stateful: one instance per stream."""

    _session = None
    _lock = threading.Lock()

    def __init__(self) -> None:
        import onnxruntime as ort

        with Vad._lock:
            if Vad._session is None:
                so = ort.SessionOptions()
                so.intra_op_num_threads = 1
                so.inter_op_num_threads = 1
                Vad._session = ort.InferenceSession(str(MODELS / "silero_vad.onnx"), sess_options=so)
        self.reset()

    def reset(self) -> None:
        self.state = np.zeros((2, 1, 128), dtype=np.float32)
        self.context = np.zeros(64, dtype=np.float32)

    def __call__(self, frame: np.ndarray) -> float:
        x = np.concatenate([self.context, frame]).reshape(1, -1).astype(np.float32)
        out, self.state = Vad._session.run(None, {"input": x, "state": self.state, "sr": np.array(SR, dtype=np.int64)})
        self.context = frame[-64:]
        return float(out.reshape(-1)[0])


class Asr:
    def __init__(self, threads: int = 8) -> None:
        import sherpa_onnx

        d = MODELS / "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"
        self.rec = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=str(d / "encoder.int8.onnx"),
            decoder=str(d / "decoder.int8.onnx"),
            joiner=str(d / "joiner.int8.onnx"),
            tokens=str(d / "tokens.txt"),
            model_type="nemo_transducer",
            num_threads=threads,
        )

    def __call__(self, audio: np.ndarray) -> str:
        if len(audio) < SR // 10:
            return ""
        peak = float(np.max(np.abs(audio))) or 1.0
        # Quiet phones: bring the level up so the recognizer isn't guessing.
        if peak < 0.25:
            audio = audio * min(8.0, 0.5 / peak)
        st = self.rec.create_stream()
        st.accept_waveform(SR, audio.astype(np.float32))
        self.rec.decode_stream(st)
        return st.result.text.strip()


class SmartTurn:
    def __init__(self) -> None:
        import onnxruntime as ort
        from transformers import WhisperFeatureExtractor

        so = ort.SessionOptions()
        so.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
        so.inter_op_num_threads = 1
        so.intra_op_num_threads = 2
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self.session = ort.InferenceSession(str(MODELS / "smart-turn-v3.2-cpu.onnx"), sess_options=so)
        self.features = WhisperFeatureExtractor(chunk_length=8)

    def __call__(self, audio: np.ndarray) -> float:
        x = audio[-8 * SR :].astype(np.float32)
        f = self.features(x, sampling_rate=SR, return_tensors="np", padding="max_length", max_length=8 * SR, truncation=True, do_normalize=True)
        out = self.session.run(None, {"input_features": f.input_features.astype(np.float32)})
        return float(np.asarray(out[0]).reshape(-1)[0])


class Tts:
    """Kyutai Pocket TTS. Streams float32 chunks at `sample_rate` as it generates."""

    VOICES = ("alba", "marius", "javert", "jean", "fantine", "cosette", "eponine", "azelma")

    # Four threads keep it ~3x faster than real time while leaving the CPU to the chat model, which
    # runs part of its experts there.
    def __init__(self, threads: int = 4) -> None:
        import torch
        from pocket_tts import TTSModel

        torch.set_num_threads(threads)
        self.torch = torch
        self.model = TTSModel.load_model()
        self.sample_rate = int(self.model.sample_rate)
        self._voices: dict[str, object] = {}
        self._lock = threading.Lock()

    def voice(self, name: str):
        name = name if name in self.VOICES else "alba"
        with self._lock:
            if name not in self._voices:
                self._voices[name] = self.model.get_state_for_audio_prompt(name)
            return self._voices[name]

    def stream(self, text: str, voice: str, stop: threading.Event) -> Iterator[np.ndarray]:
        state = self.voice(voice)
        # No inference_mode here: Pocket TTS updates its caches in place from its own thread.
        for chunk in self.model.generate_audio_stream(state, text, stop=stop):
            if stop.is_set():
                return
            yield chunk.detach().cpu().numpy().reshape(-1).astype(np.float32)


class KokoroTts:
    """Kokoro 82M (kokoro-onnx, espeak-ng phonemes, so any word is pronounced). Not a streaming model: a
    sentence is synthesized whole (~0.3 s on this CPU) and sent in short slices."""

    VOICES = (
        "bm_fable", "bm_george", "bm_lewis", "bm_daniel", "bf_emma", "bf_isabella", "bf_alice", "bf_lily",
        "af_heart", "af_bella", "af_nicole", "af_sarah", "af_nova", "am_michael", "am_fenrir", "am_puck", "am_adam", "am_echo", "am_eric", "am_liam", "am_onyx",
    )

    def __init__(self, threads: int = 6) -> None:
        import onnxruntime as ort
        from kokoro_onnx import Kokoro

        d = MODELS / "kokoro-onnx"
        so = ort.SessionOptions()
        so.intra_op_num_threads = threads
        so.inter_op_num_threads = 1
        session = ort.InferenceSession(str(d / "kokoro-v1.0.onnx"), sess_options=so, providers=["CPUExecutionProvider"])
        self.model = Kokoro.from_session(session, str(d / "voices-v1.0.bin"))
        self.sample_rate = 24_000
        self._lock = threading.Lock()

    def voice(self, name: str):
        return name if name in self.VOICES else "bm_fable"

    # John asked for a quicker pace (Dec 6 2026): 1.2 is about 10% quicker than the old 1.1 and still clear.
    SPEED = 1.2
    # Each sentence comes with ~60 ms of silence before it and ~110 ms after; trimmed to these, back-to-back
    # sentences sound like one person talking rather than lines read one at a time.
    LEAD_S, TAIL_S = 0.03, 0.07

    def stream(self, text: str, voice: str, stop: threading.Event, speed: float | None = None) -> Iterator[np.ndarray]:
        v = self.voice(voice)
        lang = "en-gb" if v.startswith("b") else "en-us"
        with self._lock:
            audio, sr = self.model.create(text, voice=v, speed=speed or self.SPEED, lang=lang)
        audio = self.trim(np.asarray(audio, dtype=np.float32).reshape(-1), sr)
        step = sr // 4
        for i in range(0, len(audio), step):
            if stop.is_set():
                return
            yield audio[i : i + step]

    @classmethod
    def trim(cls, audio: np.ndarray, sr: int, threshold: float = 0.01) -> np.ndarray:
        loud = np.flatnonzero(np.abs(audio) > threshold)
        if len(loud) == 0:
            return audio
        start = max(0, int(loud[0] - cls.LEAD_S * sr))
        end = min(len(audio), int(loud[-1] + cls.TAIL_S * sr))
        out = audio[start:end].copy()
        # A short fade at each cut, so trimming never clicks.
        fade = min(len(out) // 2, int(0.005 * sr))
        if fade > 0:
            ramp = np.linspace(0.0, 1.0, fade, dtype=np.float32)
            out[:fade] *= ramp
            out[-fade:] *= ramp[::-1]
        return out


class Engines:
    def __init__(self) -> None:
        t = time.time()
        self.asr = Asr()
        self.turn = SmartTurn()
        # Kokoro by default (John picked Fable, Dec 5 2026); REDSTONE_VOICE_ENGINE=pocket for Pocket TTS.
        self.tts = Tts() if os.environ.get("REDSTONE_VOICE_ENGINE") == "pocket" else KokoroTts()
        default_voice = self.tts.VOICES[0]
        # Warm the graphs so the first real call isn't slow.
        silence = np.zeros(SR, dtype=np.float32)
        self.asr(silence)
        self.turn(silence)
        for _ in self.tts.stream("Ready to talk.", default_voice, threading.Event()):
            pass
        Vad()
        log(f"engines ready in {time.time() - t:.1f}s")
