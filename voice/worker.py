"""Redstone voice worker: one WebSocket per Live session (/live) or mic-button dictation (/dictate). See PROTOCOL.md.

The Next server authenticates the phone and proxies the socket here (127.0.0.1 only). Turn checks,
transcript clean-up and replies go back to the Next server as the user, so they run on the chat model
with the conversation's own prompt.
"""
from __future__ import annotations

import asyncio
import json
import math
import os
import re
import threading
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor

import aiohttp
import numpy as np
from websockets.asyncio.server import ServerConnection, serve
from websockets.exceptions import ConnectionClosed

from engines import FRAME, SR, Engines, Vad, log
from textprep import Segmenter

API = os.environ.get("REDSTONE_API", "http://127.0.0.1:3000").rstrip("/")
OLLAMA = (os.environ.get("REDSTONE_OLLAMA_URL") or "http://127.0.0.1:11434").rstrip("/")
PORT = int(os.environ.get("REDSTONE_VOICE_PORT", "3010"))
KEY = os.environ.get("REDSTONE_VOICE_KEY", "")

FRAME_MS = FRAME * 1000 / SR  # 32 ms
SPEECH_P, SILENCE_P = 0.5, 0.5  # VAD: speech at or above, pause below (a noisy room hovers 0.35 to 0.5)
DEBUG_DIR = os.environ.get("REDSTONE_VOICE_DEBUG_DIR") or os.path.join(os.environ.get("REDSTONE_DATA_DIR") or "D:/OLLAMA_HOST/redstone-data", "live-debug")
START_FRAMES = 3  # ~100 ms of speech starts an utterance
RESUME_FRAMES = 3  # ~100 ms of speech after a pause means they kept talking
PREROLL = 10  # ~320 ms kept from just before speech starts
PAUSE_MS = 200  # silence before a pause is judged
BARGE_MS = 300  # talking over the reply this long, with real words, interrupts it
MAX_UTTERANCE_S = 120

ASR_POOL = ThreadPoolExecutor(1, thread_name_prefix="asr")
TURN_POOL = ThreadPoolExecutor(1, thread_name_prefix="turn")
TTS_POOL = ThreadPoolExecutor(2, thread_name_prefix="tts")


def _logit(p: float) -> float:
    p = min(max(p, 0.002), 0.998)
    return math.log(p / (1 - p))


def fuse(p_text: float, p_audio: float) -> float:
    """The chat model reads meaning and context; Smart Turn hears intonation. Weighted in log-odds."""
    z = 0.75 * _logit(p_text) + 0.25 * _logit(p_audio)
    return 1 / (1 + math.exp(-z))


def wait_for(p: float) -> float:
    """Silence (ms) to wait before sending: ~0.6 s when clearly done, up to 12 s mid-thought."""
    return 600 + 11_400 * (1 - p) ** 2


# Sounds, not words: a hum or a backchannel while the reply plays shouldn't cut it off.
_HUM = re.compile(r"(m+|h*m+h*m*|u+h+|u+m+|a+h+|o+h+|e+r+m*|h+u+h+|uh-?huh|mm-?hmm|hmm+)")


def lexical(text: str) -> list[str]:
    return [w for w in re.findall(r"[a-z']+(?:-[a-z']+)?", text.lower()) if not _HUM.fullmatch(w)]


def has_words(text: str) -> bool:
    return bool(re.search(r"[A-Za-z0-9]", text))


def words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", text.lower())


def pcm16(x: np.ndarray) -> bytes:
    return (np.clip(x, -1.0, 1.0) * 32767).astype("<i2").tobytes()


class Session:
    def __init__(self, ws: ServerConnection, auth: str, eng: Engines, http: aiohttp.ClientSession) -> None:
        self.ws, self.auth, self.eng, self.http = ws, auth, eng, http
        self.vad = Vad()
        self.conversation: str | None = None
        self.settings: dict = {}
        self.voice = "alba"
        self.muted = False
        self.state = ""
        self.seq = 0
        self.leftover = np.zeros(0, dtype=np.float32)
        self.preroll: deque[np.ndarray] = deque(maxlen=PREROLL)
        self.reset_utterance()
        self.reply: Reply | None = None
        self.carry = ""  # words from a reply that was cut off before it started
        # Diagnostics: what the phone actually sent.
        self.audio_bytes = 0
        self.audio_msgs = 0
        self.peak = 0.0
        self.max_p = 0.0
        self.last_report = time.monotonic()
        self.recent_p: deque[float] = deque(maxlen=62)  # ~2 s of VAD scores
        self.recording: list[np.ndarray] = []  # this session's audio, saved for debugging (last 120 s)

    # ---- utterance state ----
    def reset_utterance(self) -> None:
        self.utt: list[np.ndarray] | None = None
        self.speech_run = 0
        self.voiced_run = 0
        self.silence_ms = 0.0
        self.voiced_ms = 0.0
        self.speech_end = 0.0
        self.judge: asyncio.Task | None = None
        self.decision: dict | None = None
        self.barge_checks = 0
        self.barge_task: asyncio.Task | None = None
        self.asr_marks: list[tuple[int, str]] = []  # (frames, transcript) at each earlier pause
        self.cut_in = False  # this utterance started by talking over a reply

    def drop_pending(self) -> None:
        # A turn check already sent to the model is left to finish (it's one short line): cutting Ollama
        # requests off mid-stream is the one thing that has wedged its queue here.
        if self.judge:
            self.judge.cancel()
            self.judge = None
        self.decision = None

    # ---- outbound ----
    async def send(self, msg: dict) -> None:
        try:
            await self.ws.send(json.dumps(msg))
        except ConnectionClosed:
            pass

    async def set_state(self, s: str) -> None:
        if s != self.state:
            self.state = s
            await self.send({"t": "state", "s": s})

    def spawn(self, coro) -> asyncio.Task:
        task = asyncio.create_task(coro)
        task.add_done_callback(lambda t: t.cancelled() or not t.exception() or log("task failed:", repr(t.exception())))
        return task

    async def warm(self) -> None:
        """Load the chat model now, so the first pause isn't judged while Ollama is still loading it."""
        model = self.settings.get("model")
        if not model:
            return
        headers = {"Content-Type": "application/json"}
        if os.environ.get("OLLAMA_API_KEY"):
            headers["Authorization"] = f"Bearer {os.environ['OLLAMA_API_KEY']}"
        t = time.monotonic()
        try:
            async with self.http.post(f"{OLLAMA}/api/generate", json={"model": model, "keep_alive": "30m"}, headers=headers, timeout=aiohttp.ClientTimeout(total=120)) as r:
                await r.read()
            took = time.monotonic() - t
            if took > 1:
                log(f"loaded {model} in {took:.1f}s")
        except Exception as e:
            log("warm-up failed:", e)

    # ---- Next server calls (as the user) ----
    async def voice_api(self, action: str, **body) -> dict:
        payload = {"action": action, "conversationId": self.conversation, "settings": self.settings, **body}
        async with self.http.post(f"{API}/api/voice", json=payload, headers={"Authorization": self.auth}, timeout=aiohttp.ClientTimeout(total=15)) as r:
            data = await r.json(content_type=None)
            if r.status != 200:
                raise RuntimeError(data.get("error", f"HTTP {r.status}"))
            return data

    # ---- inbound ----
    async def on_text(self, msg: dict) -> bool:
        t = msg.get("t")
        if t == "hello":
            conv = msg.get("conversationId")
            self.conversation = conv if isinstance(conv, str) and re.fullmatch(r"[\w-]{8,64}", conv) else None
            settings = msg.get("settings") if isinstance(msg.get("settings"), dict) else {}
            self.settings = {**settings, "spoken": True}
            self.settings.setdefault("think", False)
            v = msg.get("voice")
            # The server's voice wins unless the phone asks for one this engine has (the app's picker still
            # lists the old Pocket voices).
            self.voice = v if isinstance(v, str) and v in self.eng.tts.VOICES else self.eng.tts.VOICES[0]
            log(f"hello conversation={self.conversation} model={self.settings.get('model')} voice={self.voice}")
            self.spawn(self.warm())
            await self.send({"t": "ready"})
            await self.set_state("listening")
        elif t == "playing":
            if self.reply:
                self.reply.on_playing(int(msg.get("seq", -1)))
        elif t == "played":
            if self.reply:
                self.reply.on_played(int(msg.get("seq", -1)))
        elif t == "mute":
            self.muted = bool(msg.get("on"))
            if self.muted:
                self.drop_pending()
                self.reset_utterance()
                self.preroll.clear()
                self.vad.reset()
                if not self.reply:
                    await self.set_state("listening")
        elif t == "interrupt":
            if self.reply:
                await self.reply.interrupt("tap")
        elif t == "end":
            return False
        return True

    def audio_report(self, why: str) -> None:
        log(
            f"audio {why}: {self.audio_msgs} frames, {self.audio_bytes / 32000:.1f}s at 16 kHz, "
            f"peak {self.peak:.3f}, best speech chance {self.max_p:.2f}, muted={self.muted}, hello={'yes' if self.settings else 'no'}"
        )

    def on_audio(self, data: bytes) -> None:
        self.audio_msgs += 1
        self.audio_bytes += len(data)
        if self.audio_msgs == 1:
            log(f"first audio frame: {len(data)} bytes")
        now = time.monotonic()
        if now - self.last_report > 3:
            self.last_report = now
            if self.recent_p:
                rp = list(self.recent_p)
                log(
                    f"vad 2s: mean {sum(rp) / len(rp):.2f}, below 0.5 {sum(x < 0.5 for x in rp)}/{len(rp)}, "
                    f"silence {self.silence_ms:.0f}ms, utterance {'yes' if self.utt is not None else 'no'}, judging {bool(self.judge)}, decided {bool(self.decision)}"
                )
        if self.muted or not self.settings:
            return
        x = np.frombuffer(data[: len(data) // 2 * 2], dtype="<i2").astype(np.float32) / 32768.0
        if len(x):
            self.peak = max(self.peak, float(np.max(np.abs(x))))
            self.recording.append(x)
            if len(self.recording) > 3000:  # ~120 s of 40 ms frames
                del self.recording[:500]
        buf = np.concatenate([self.leftover, x])
        n = len(buf) // FRAME
        for i in range(n):
            self.on_frame(buf[i * FRAME : (i + 1) * FRAME])
        self.leftover = buf[n * FRAME :]

    def on_frame(self, f: np.ndarray) -> None:
        p = self.vad(f)
        self.max_p = max(self.max_p, p)
        self.recent_p.append(p)
        voiced, silent = p >= SPEECH_P, p < SILENCE_P

        if self.utt is None:
            self.preroll.append(f)
            self.speech_run = self.speech_run + 1 if voiced else 0
            if self.speech_run >= START_FRAMES:
                self.utt = list(self.preroll)
                self.preroll.clear()
                self.voiced_ms = self.speech_run * FRAME_MS
                self.speech_run = 0
                self.spawn(self.on_speech_start())
            return

        self.utt.append(f)
        if voiced:
            self.voiced_run += 1
            if self.silence_ms > 0 and self.voiced_run >= RESUME_FRAMES:
                # They kept talking: whatever was being decided about the pause no longer applies.
                if self.judge or self.decision:
                    self.drop_pending()
                    self.spawn(self.set_state("hearing"))
                self.silence_ms = 0
            if self.silence_ms == 0:
                self.voiced_ms += FRAME_MS
                self.speech_end = time.monotonic()
            self.check_barge()
        elif silent:
            self.voiced_run = 0
            self.silence_ms += FRAME_MS

        if self.reply and not self.reply.interrupted and not self.reply_cut_by_this():
            # Still deciding whether this is the user talking over the reply.
            if self.silence_ms >= 700:
                log("ignored sound during reply")
                self.reset_utterance()
            return

        if self.silence_ms >= PAUSE_MS and not self.judge and not self.decision:
            self.judge = self.spawn(self.judge_pause())
        if self.decision and self.silence_ms >= self.decision["wait"]:
            self.commit()
        elif len(self.utt) * FRAME_MS > MAX_UTTERANCE_S * 1000 and not self.judge:
            self.decision = self.decision or {"text": "", "p": 1.0, "wait": 0}
            self.commit()

    def reply_cut_by_this(self) -> bool:
        return bool(self.reply and self.reply.cut_by is self.utt)

    async def on_speech_start(self) -> None:
        if not self.reply or self.reply.interrupted:
            await self.set_state("hearing")

    # ---- talking over the reply ----
    def check_barge(self) -> None:
        r = self.reply
        if not r or r.interrupted or self.barge_task or self.utt is None:
            return
        if self.voiced_ms < BARGE_MS * (1 + self.barge_checks):
            return
        self.barge_checks += 1
        self.barge_task = self.spawn(self.judge_barge(np.concatenate(self.utt), self.utt))

    async def judge_barge(self, audio: np.ndarray, utt: list) -> None:
        try:
            text = await asyncio.get_running_loop().run_in_executor(ASR_POOL, self.eng.asr, audio)
            r = self.reply
            if not r or r.interrupted or self.utt is not utt:
                return
            if not lexical(text):
                log(f"sound ignored during reply: {text!r}")
                return
            if r.is_echo(text):
                log(f"echo ignored: {text!r}")
                return
            log(f"barge-in: {text!r}")
            r.cut_by = utt
            self.cut_in = True
            await r.interrupt("barge")
            await self.set_state("hearing")
        finally:
            self.barge_task = None

    # ---- deciding when they're done ----
    async def transcribe(self) -> str:
        """Transcript of the utterance so far. Short ones are decoded whole (context helps the
        recognizer); in a long one, audio well before an earlier pause isn't decoded again."""
        loop = asyncio.get_running_loop()
        n = len(self.utt)
        per_s = 1000 / FRAME_MS
        start, prefix = 0, ""
        if n > 25 * per_s:
            for frames, text in reversed(self.asr_marks):
                if n - frames >= 10 * per_s:
                    start, prefix = frames, text
                    break
        new = await loop.run_in_executor(ASR_POOL, self.eng.asr, np.concatenate(self.utt[start:n]))
        text = f"{prefix} {new}".strip()
        self.asr_marks.append((n, text))
        return text

    async def judge_stream(self, heard: str, p_fut: asyncio.Future, text_fut: asyncio.Future) -> None:
        """One call to the chat model: chance they're done (first token), then the clean transcript."""
        payload = {"action": "judge", "conversationId": self.conversation, "settings": self.settings, "heard": heard, "interrupted": self.cut_in}
        try:
            async with self.http.post(f"{API}/api/voice", json=payload, headers={"Authorization": self.auth}, timeout=aiohttp.ClientTimeout(total=60)) as r:
                if r.status != 200:
                    raise RuntimeError((await r.json(content_type=None)).get("error", f"HTTP {r.status}"))
                async for line in r.content:
                    if not line.strip():
                        continue
                    d = json.loads(line)
                    if "error" in d:
                        raise RuntimeError(d["error"])
                    if "p" in d and not p_fut.done():
                        p_fut.set_result(float(d["p"]))
                    if "text" in d:
                        text_fut.set_result(d["text"])
                        return
        except asyncio.CancelledError:
            raise
        except Exception as e:
            log("judge failed:", e)
        finally:
            if not p_fut.done():
                p_fut.set_result(None)
            if not text_fut.done():
                text_fut.set_result(heard)

    async def judge_pause(self) -> None:
        me = asyncio.current_task()
        reader = None
        try:
            audio = np.concatenate(self.utt)
            loop = asyncio.get_running_loop()
            t0 = time.monotonic()
            turn_f = loop.run_in_executor(TURN_POOL, self.eng.turn, audio)
            text = await self.transcribe()
            p_audio = await turn_f
            t_asr = time.monotonic()
            if not has_words(text):
                if self.voiced_ms < 1500:
                    log(f"no words in {len(audio) / SR:.1f}s of sound; dropped")
                    self.reset_utterance()
                    await self.set_state("speaking" if self.reply else "listening")
                return
            heard = f"{self.carry} {text}".strip()
            p_fut, text_fut = loop.create_future(), loop.create_future()
            reader = self.spawn(self.judge_stream(heard, p_fut, text_fut))
            p_text = await p_fut
            if p_text is None:  # the model is busy or down: go by the sound alone
                p_text = p_audio
            p = fuse(p_text, p_audio)
            wait = wait_for(p)
            t_done = time.monotonic()
            log(
                f"pause: p={p:.3f} (text {p_text:.3f}, audio {p_audio:.3f}) wait={wait:.0f}ms "
                f"asr={1000 * (t_asr - t0):.0f}ms check={1000 * (t_done - t_asr):.0f}ms | {heard}"
            )
            self.decision = {"text": heard, "p": p, "wait": wait, "reader": reader, "text_fut": text_fut, "t": t_done}
            reader = None
            await self.send({"t": "endpoint", "p": round(p, 3), "waitMs": int(wait)})
            if self.silence_ms >= wait and self.judge is me:
                self.judge = None
                self.commit()
        except asyncio.CancelledError:
            raise
        finally:
            if self.judge is me:
                self.judge = None

    async def clean(self, heard: str) -> str:
        t = time.monotonic()
        try:
            r = await self.voice_api("clean", heard=heard)
            log(f"clean {1000 * (time.monotonic() - t):.0f}ms: {r['text']}")
            return r["text"]
        except Exception as e:
            log("clean failed:", e)
            return heard

    def commit(self) -> None:
        d = self.decision
        if not d:
            return
        self.decision = None
        self.reset_utterance()
        self.preroll.clear()
        self.carry = ""
        if not d["text"]:
            return
        if self.reply and not self.reply.interrupted:
            return
        self.reply = Reply(self, d)
        self.reply.task = self.spawn(self.reply.run())


class Reply:
    def __init__(self, s: Session, decision: dict) -> None:
        self.s = s
        self.decision = decision
        self.turn_id: str | None = None
        self.message_id: str | None = None
        self.user_message_id: str | None = None
        self.text = decision["text"]
        self.retract = False
        self.heard_at_cut = ""
        self.heard_s_at_cut = 0.0
        self.generated = False  # the model has finished writing the reply
        self.stop = threading.Event()
        self.interrupted = False
        self.cut_by: list | None = None
        self.segments: dict[int, str] = {}
        self.seconds: dict[int, float] = {}  # audio length of each segment
        self.playing: dict[int, float] = {}  # when each segment started playing on the phone
        self.played: set[int] = set()
        self.last_seq: int | None = None
        self.finished = False
        self.queue: asyncio.Queue[str | None] = asyncio.Queue()
        self.task: asyncio.Task | None = None
        self.started = time.monotonic()
        self.first_audio: float | None = None

    def heard(self) -> str:
        """What the user actually heard: finished sentences, plus the part of the one cut off."""
        parts = [self.segments[i] for i in sorted(self.played) if i in self.segments]
        current = [i for i in self.playing if i not in self.played and i in self.segments]
        if current:
            i = max(current)
            frac = (time.monotonic() - self.playing[i]) / max(self.seconds.get(i, 0.0), 0.1)
            ws = self.segments[i].split()
            keep = int(len(ws) * min(max(frac, 0.0), 1.0))
            if keep:
                parts.append(" ".join(ws[:keep]).rstrip(",;:") + "…")
        return " ".join(parts)

    def heard_seconds(self) -> float:
        done = sum(self.seconds.get(i, 0.0) for i in self.played)
        current = [i for i in self.playing if i not in self.played]
        if current:
            i = max(current)
            done += min(time.monotonic() - self.playing[i], self.seconds.get(i, 0.0))
        return done

    def on_playing(self, seq: int) -> None:
        if seq in self.segments:
            self.playing[seq] = time.monotonic()

    def is_echo(self, text: str) -> bool:
        """The phone cancels echo, but if the reply leaks back in, don't let it interrupt itself."""
        heard = words(text)
        if not heard or len(heard) > 8:
            return False
        recent = [self.segments[i] for i in sorted(self.segments)[-2:]]
        spoken = set(words(" ".join(recent)))
        return sum(w in spoken for w in heard) / len(heard) >= 0.7

    def on_played(self, seq: int) -> None:
        if seq in self.segments:
            self.played.add(seq)
            if self.finished and seq == self.last_seq and not self.interrupted:
                self.s.spawn(self.done_speaking())

    async def done_speaking(self) -> None:
        if self.s.reply is self:
            self.s.reply = None
            if self.s.utt is None:
                await self.s.set_state("listening")

    async def interrupt(self, why: str) -> None:
        if self.interrupted:
            return
        self.interrupted = True
        self.stop.set()
        await self.s.send({"t": "flush"})
        # What they heard is fixed the moment they cut in; the playback clock keeps running after.
        self.heard_at_cut = self.heard()
        self.heard_s_at_cut = self.heard_seconds()
        log(f"reply cut ({why}) after hearing: {self.heard_at_cut!r}")
        if self.turn_id:
            if why == "barge" and self.heard_s_at_cut < 1.0:
                # Cut off before a word of the reply played: they weren't done. Take the message back
                # and run it together with what they're saying now.
                self.retract = True
                self.s.carry = self.text
            if not self.generated:
                try:
                    async with self.s.http.post(f"{API}/api/turns/{self.turn_id}/stop", headers={"Authorization": self.s.auth}) as r:
                        await r.read()
                except Exception as e:
                    log("stop failed:", e)
        elif self.task:
            # Cut off before the reply even started: carry what they said into the next message.
            self.s.carry = self.decision["text"]
            self.task.cancel()
        if self.s.reply is self:
            self.s.reply = None

    async def run(self) -> None:
        s = self.s
        fut = self.decision.get("text_fut")
        t0 = time.monotonic()
        text = self.decision["text"]
        if fut:
            try:
                text = await asyncio.wait_for(asyncio.shield(fut), 4)
            except (asyncio.TimeoutError, Exception):
                pass
        else:
            text = await s.clean(text)
        t1 = time.monotonic()
        self.text = text
        await s.send({"t": "user", "text": text})
        await s.set_state("thinking")
        speaker = s.spawn(self.speak())
        try:
            await self.read_turn(text)
        finally:
            await self.queue.put(None)
        await speaker
        if self.interrupted and self.message_id and s.conversation:
            try:
                if self.retract and self.user_message_id:
                    await s.voice_api("truncate", messageId=self.user_message_id, heard="", retract=True)
                    log("took the message back; it continues in the next one")
                else:
                    r = await s.voice_api("truncate", messageId=self.message_id, heard=self.heard_at_cut)
                    log(f"stored reply cut to what was heard ({r.get('truncated')})")
            except Exception as e:
                log("truncate failed:", e)
        log(
            f"reply: clean wait {1000 * (t1 - t0):.0f}ms, first audio "
            + (f"{1000 * (self.first_audio - self.decision['t']):.0f}ms after the pause was judged" if self.first_audio else "none")
        )

    async def read_turn(self, text: str) -> None:
        s = self.s
        if not s.conversation:
            import uuid

            s.conversation = str(uuid.uuid4())
        body = {"action": "send", "content": text, "attachmentIds": [], "settings": s.settings}
        seg = Segmenter()
        async with s.http.post(
            f"{API}/api/conversations/{s.conversation}/turns",
            json=body,
            headers={"Authorization": s.auth},
            timeout=aiohttp.ClientTimeout(total=900, sock_read=300),
        ) as r:
            if r.status != 200:
                data = await r.json(content_type=None)
                await s.send({"t": "error", "message": data.get("error", f"The reply failed ({r.status}).")})
                return
            lines = r.content.__aiter__()
            first = True
            while True:
                try:
                    # If the model doesn't start within 25 s, say so rather than sit in "thinking".
                    line = await (asyncio.wait_for(lines.__anext__(), 25) if first else lines.__anext__())
                except StopAsyncIteration:
                    break
                except asyncio.TimeoutError:
                    await s.send({"t": "error", "message": "The model isn't answering. Ollama may need a restart."})
                    log("turn: no answer from the model in 25 s")
                    return
                if not line.strip():
                    continue
                e = json.loads(line)
                t = e.get("t")
                if t not in ("turn", "status"):
                    first = False
                if t == "done":
                    self.generated = True
                    # The reply's text is final (the server may still be checking memory): speak the last sentence now.
                    if not self.interrupted:
                        for sentence in seg.flush():
                            await self.queue.put(sentence)
                if t == "turn":
                    self.turn_id = e.get("turnId")
                    self.message_id = (e.get("assistant") or {}).get("id")
                    self.user_message_id = (e.get("userMessage") or {}).get("id")
                    await s.send({"t": "turn", "turnId": self.turn_id, "conversationId": s.conversation})
                elif t == "content" and not self.interrupted:
                    for sentence in seg.feed(e.get("d", "")):
                        await self.queue.put(sentence)
                elif t == "error" and not self.interrupted:
                    await s.send({"t": "error", "message": e.get("message", "The reply failed.")})
                elif t == "turn_end":
                    break
        if not self.interrupted:
            for sentence in seg.flush():
                await self.queue.put(sentence)

    async def speak(self) -> None:
        s = self.s
        loop = asyncio.get_running_loop()
        sr = s.eng.tts.sample_rate
        audio_s = 0.0
        while True:
            text = await self.queue.get()
            if text is None or self.interrupted:
                break
            s.seq += 1
            seq = s.seq
            self.segments[seq] = text
            await s.send({"t": "seg", "seq": seq, "text": text, "sampleRate": sr})
            chunks: asyncio.Queue = asyncio.Queue()

            def generate(text=text) -> None:
                try:
                    for c in s.eng.tts.stream(text, s.voice, self.stop):
                        loop.call_soon_threadsafe(chunks.put_nowait, c)
                except Exception as e:  # keep the session alive if one sentence fails
                    log("tts failed:", repr(e))
                finally:
                    loop.call_soon_threadsafe(chunks.put_nowait, None)

            job = loop.run_in_executor(TTS_POOL, generate)
            while (c := await chunks.get()) is not None:
                if self.interrupted:
                    continue
                if self.first_audio is None:
                    self.first_audio = time.monotonic()
                    if s.reply is self:
                        await s.set_state("speaking")
                audio_s += len(c) / sr
                self.seconds[seq] = self.seconds.get(seq, 0.0) + len(c) / sr
                try:
                    await s.ws.send(pcm16(c))
                except ConnectionClosed:
                    self.interrupted = True
            await job
            if self.interrupted:
                break
            await s.send({"t": "seg_end", "seq": seq})
            self.last_seq = seq
        if self.interrupted:
            return
        self.finished = True
        await s.send({"t": "turn_end"})
        if self.last_seq is None or self.last_seq in self.played:
            await self.done_speaking()
        else:
            # If the phone never confirms playback, don't stay stuck in "speaking".
            remaining = audio_s - (time.monotonic() - (self.first_audio or time.monotonic()))
            await asyncio.sleep(max(0.0, remaining) + 1.5)
            if not self.interrupted and self.s.reply is self:
                await self.done_speaking()


# ---- the mic button: dictation ----
DICTATE_PAUSE_MS = 350  # a pause this long closes a stretch of speech, which is transcribed while they go on
DICTATE_MIN_S = 1.0  # shorter stretches wait for the next pause: the recognizer does better with more context
DICTATE_MAX_STRETCH_S = 15  # a stretch with no pause in it is cut here anyway
MAX_DICTATION_S = 600
# The open stretch is transcribed again this often while they talk, so the words show as they're said. Slower when a
# pass takes longer (a long stretch, or Live using the recognizer), so it never queues up behind itself.
INTERIM_MS = 450
INTERIM_MIN_S = 0.4


class Dictation:
    """One recording from the mic button: audio in, text out, no reply. Each stretch of speech is transcribed
    at the next pause while they keep talking (sent back as `partial`), so the text is nearly done when they
    stop; then the chat model cleans it up with the conversation as context (`final`). In between, the open stretch
    is transcribed again every half second or so, so the words show while they're said (`partial` with `stable`, how
    much of the text is settled). See PROTOCOL.md."""

    def __init__(self, ws: ServerConnection, auth: str, eng: Engines, http: aiohttp.ClientSession) -> None:
        self.ws, self.auth, self.eng, self.http = ws, auth, eng, http
        self.vad = Vad()
        self.conversation: str | None = None
        self.settings: dict = {}
        self.leftover = np.zeros(0, dtype=np.float32)
        self.stretch: list[np.ndarray] = []  # frames since the last cut
        self.voiced = 0  # voiced frames in the stretch
        self.silence_ms = 0.0
        self.frames = 0
        self.texts: list[str] = []
        self.chain: asyncio.Task | None = None  # transcriptions run one after another, in order
        self.asr_ms = 0.0
        self.stretch_id = 0  # bumped at each cut, so a late guess for a stretch already cut is dropped
        self.interim: asyncio.Task | None = None
        self.interim_at = 0.0
        self.interim_gap = INTERIM_MS / 1000
        self.interims = 0

    async def send(self, msg: dict) -> None:
        try:
            await self.ws.send(json.dumps(msg))
        except ConnectionClosed:
            pass

    def hello(self, msg: dict) -> None:
        conv = msg.get("conversationId")
        self.conversation = conv if isinstance(conv, str) and re.fullmatch(r"[\w-]{8,64}", conv) else None
        self.settings = msg.get("settings") if isinstance(msg.get("settings"), dict) else {}

    def on_audio(self, data: bytes) -> None:
        if not self.settings or self.frames * FRAME_MS / 1000 > MAX_DICTATION_S:
            return
        x = np.frombuffer(data[: len(data) // 2 * 2], dtype="<i2").astype(np.float32) / 32768.0
        buf = np.concatenate([self.leftover, x])
        n = len(buf) // FRAME
        for i in range(n):
            self.on_frame(buf[i * FRAME : (i + 1) * FRAME])
        self.leftover = buf[n * FRAME :]

    def on_frame(self, f: np.ndarray) -> None:
        self.frames += 1
        p = self.vad(f)
        self.stretch.append(f)
        if p >= SPEECH_P:
            self.voiced += 1
            self.silence_ms = 0.0
        else:
            self.silence_ms += FRAME_MS
        if not self.voiced:
            del self.stretch[:-PREROLL]  # only silence so far: keep a short lead-in
            return
        length_s = len(self.stretch) * FRAME_MS / 1000
        if (self.silence_ms >= DICTATE_PAUSE_MS and length_s >= DICTATE_MIN_S) or length_s >= DICTATE_MAX_STRETCH_S:
            self.cut()
            return
        now = time.monotonic()
        # Not while an earlier stretch is still being transcribed: that guess would show without its words, and it
        # would hold the one recognizer ahead of them.
        if (length_s >= INTERIM_MIN_S and self.silence_ms < DICTATE_PAUSE_MS and now - self.interim_at >= self.interim_gap
                and (self.interim is None or self.interim.done()) and (self.chain is None or self.chain.done())):
            self.interim_at = now
            self.interim = asyncio.ensure_future(self.guess(np.concatenate(self.stretch), self.stretch_id))

    def cut(self) -> None:
        if self.voiced * FRAME_MS < 150:  # a click or a breath, not words
            self.stretch, self.voiced = self.stretch[-PREROLL:], 0
            self.stretch_id += 1  # and a guess made from it is dropped
            return
        audio = np.concatenate(self.stretch)
        self.stretch, self.voiced, self.silence_ms = [], 0, 0.0
        self.stretch_id += 1
        self.chain = asyncio.ensure_future(self.transcribe(audio, self.chain))

    async def guess(self, audio: np.ndarray, stretch_id: int) -> None:
        """The open stretch so far, for showing while they talk. Dropped if the stretch was cut meanwhile."""
        t = time.monotonic()
        try:
            text = (await asyncio.get_running_loop().run_in_executor(ASR_POOL, self.eng.asr, audio)).strip()
        except Exception as e:
            log("dictation: interim asr failed:", e)
            return
        took = time.monotonic() - t
        self.interim_gap = max(INTERIM_MS / 1000, took * 1.5)
        self.interims += 1
        if stretch_id != self.stretch_id or not (text and has_words(text)) or (self.chain and not self.chain.done()):
            return
        settled = " ".join(self.texts)
        await self.send({"t": "partial", "text": f"{settled} {text}".strip(), "stable": len(settled)})

    async def transcribe(self, audio: np.ndarray, before: asyncio.Task | None) -> None:
        if before:
            await before
        t = time.monotonic()
        try:
            text = (await asyncio.get_running_loop().run_in_executor(ASR_POOL, self.eng.asr, audio)).strip()
        except Exception as e:
            log("dictation: asr failed:", e)
            return
        self.asr_ms += 1000 * (time.monotonic() - t)
        if text and has_words(text):
            self.texts.append(text)
            settled = " ".join(self.texts)
            await self.send({"t": "partial", "text": settled, "stable": len(settled)})

    async def finish(self) -> None:
        """They tapped stop: transcribe what's left, clean it up, send `final`."""
        stopped = time.monotonic()
        if self.voiced:
            self.cut()
        if self.chain:
            await self.chain
        heard = " ".join(self.texts).strip()
        text = heard
        if heard:
            try:
                payload = {"action": "dictate", "conversationId": self.conversation, "settings": self.settings, "heard": heard}
                async with self.http.post(f"{API}/api/voice", json=payload, headers={"Authorization": self.auth}, timeout=aiohttp.ClientTimeout(total=60)) as r:
                    data = await r.json(content_type=None)
                    if r.status != 200:
                        raise RuntimeError(data.get("error", f"HTTP {r.status}"))
                    text = data["text"]
            except Exception as e:
                log("dictation: clean-up failed, sending what was heard:", e)
        log(
            f"dictation: {self.frames * FRAME_MS / 1000:.1f}s of audio, {len(self.texts)} stretches, {self.interims} interim passes, asr {self.asr_ms:.0f}ms, "
            f"stop to text {1000 * (time.monotonic() - stopped):.0f}ms"
        )
        await self.send({"t": "final", "text": text, "raw": heard})


async def warm_model(http: aiohttp.ClientSession, model: str | None) -> None:
    if not model:
        return
    headers = {"Content-Type": "application/json"}
    if os.environ.get("OLLAMA_API_KEY"):
        headers["Authorization"] = f"Bearer {os.environ['OLLAMA_API_KEY']}"
    try:
        async with http.post(f"{OLLAMA}/api/generate", json={"model": model, "keep_alive": "30m"}, headers=headers, timeout=aiohttp.ClientTimeout(total=120)) as r:
            await r.read()
    except Exception as e:
        log("dictation: warm-up failed:", e)


async def dictate(ws: ServerConnection, eng: Engines, http: aiohttp.ClientSession) -> None:
    d = Dictation(ws, ws.request.headers.get("Authorization", ""), eng, http)
    try:
        async for message in ws:
            if isinstance(message, bytes):
                d.on_audio(message)
                continue
            try:
                msg = json.loads(message)
            except json.JSONDecodeError:
                continue
            t = msg.get("t")
            if t == "hello":
                d.hello(msg)
                await d.send({"t": "ready"})
                # Load the chat model while they talk, so the clean-up at the end doesn't wait for it.
                asyncio.ensure_future(warm_model(http, d.settings.get("model")))
            elif t == "stop":
                await d.finish()
                break
            elif t == "cancel":
                break
    except ConnectionClosed:
        pass
    finally:
        for task in (d.chain, d.interim):
            if task and not task.done():
                task.cancel()
    try:
        await ws.close()
    except Exception:
        pass


async def handle(ws: ServerConnection, eng: Engines, http: aiohttp.ClientSession) -> None:
    if ws.request.path.startswith("/dictate"):
        return await dictate(ws, eng, http)
    auth = ws.request.headers.get("Authorization", "")
    s = Session(ws, auth, eng, http)
    log("session open")
    try:
        async for message in ws:
            if isinstance(message, bytes):
                s.on_audio(message)
            else:
                try:
                    msg = json.loads(message)
                except json.JSONDecodeError:
                    continue
                if msg.get("t") != "played" and msg.get("t") != "playing":
                    log(f"phone: {json.dumps(msg)[:700]}")
                if not await s.on_text(msg):
                    break
    except ConnectionClosed:
        pass
    finally:
        s.drop_pending()
        if s.reply:
            await s.reply.interrupt("closed")
        s.audio_report("total")
        if s.recording:
            try:
                import soundfile as sf

                os.makedirs(DEBUG_DIR, exist_ok=True)
                name = os.path.join(DEBUG_DIR, time.strftime("%Y%m%d-%H%M%S") + ".wav")
                sf.write(name, np.concatenate(s.recording), SR, subtype="PCM_16")
                old = sorted(f for f in os.listdir(DEBUG_DIR) if f.endswith(".wav"))
                for f in old[:-5]:  # keep the last five sessions
                    os.remove(os.path.join(DEBUG_DIR, f))
                log(f"saved session audio: {name}")
            except Exception as e:
                log("couldn't save session audio:", e)
        log(f"session closed ({ws.close_code} {ws.close_reason!r})")


def check_request(connection, request):
    if KEY and request.headers.get("X-Redstone-Voice-Key") != KEY:
        return connection.respond(403, "Forbidden\n")
    if not request.headers.get("Authorization"):
        return connection.respond(401, "Unauthorized\n")
    return None


async def main() -> None:
    eng = await asyncio.get_running_loop().run_in_executor(None, Engines)
    async with aiohttp.ClientSession() as http:
        async with serve(lambda ws: handle(ws, eng, http), "127.0.0.1", PORT, process_request=check_request, max_size=2**20, ping_interval=20, ping_timeout=30) as server:
            # PORT 0 picks a free port; the Next server reads it from this line.
            port = next(iter(server.sockets)).getsockname()[1]
            log(f"voice worker on 127.0.0.1:{port}, API {API}")
            await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
