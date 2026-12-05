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


class Engines:
    def __init__(self) -> None:
        t = time.time()
        self.asr = Asr()
        self.turn = SmartTurn()
        self.tts = Tts()
        self.tts.voice("alba")
        # Warm the graphs so the first real call isn't slow.
        silence = np.zeros(SR, dtype=np.float32)
        self.asr(silence)
        self.turn(silence)
        for _ in self.tts.stream("Ready.", "alba", threading.Event()):
            pass
        Vad()
        log(f"engines ready in {time.time() - t:.1f}s")
