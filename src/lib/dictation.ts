"use client";

import { create } from "zustand";
import type { TurnSettings } from "./types";

/**
 * The composer's mic button: microphone audio goes to the server's dictation socket (voice/PROTOCOL.md,
 * "Dictation"), the words come back while you talk, and when you're done the chat model tidies them.
 * Nothing is recognized in the browser.
 */

const RATE = 16000;
const CHUNK = 640; // 40 ms of 16 kHz audio per message

// Resamples the microphone to 16 kHz mono 16-bit PCM in the audio thread: a linear-phase low-pass (63-tap
// Blackman-windowed sinc at 7.2 kHz, so speech keeps its top end), then linear interpolation. Each 40 ms chunk
// goes to the page with its loudness. (Two one-pole filters kept only 0.91 correlation with the source clip.)
const WORKLET = `
class RedstonePcm extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ratio = sampleRate / ${RATE};
    const N = 63, fc = 7200 / sampleRate;
    this.h = new Float32Array(N);
    let s = 0;
    for (let k = 0; k < N; k++) {
      const m = k - (N - 1) / 2;
      const sinc = m === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * m) / (Math.PI * m);
      const w = 0.42 - 0.5 * Math.cos(2 * Math.PI * k / (N - 1)) + 0.08 * Math.cos(4 * Math.PI * k / (N - 1));
      this.h[k] = sinc * w;
      s += this.h[k];
    }
    for (let k = 0; k < N; k++) this.h[k] /= s;
    this.hist = new Float32Array(N); this.pos = 0;
    this.prev = 0; this.t = 1;
    this.out = new Int16Array(${CHUNK}); this.n = 0; this.sum = 0;
  }
  filter(x) {
    const N = this.h.length;
    this.hist[this.pos] = x;
    let y = 0;
    for (let k = 0, j = this.pos; k < N; k++, j = j === 0 ? N - 1 : j - 1) y += this.h[k] * this.hist[j];
    this.pos = this.pos === N - 1 ? 0 : this.pos + 1;
    return y;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    for (let i = 0; i < ch.length; i++) {
      const cur = this.ratio > 1 ? this.filter(ch[i]) : ch[i];
      while (this.t <= 1) {
        const v = Math.max(-1, Math.min(1, this.prev + (cur - this.prev) * this.t));
        this.out[this.n++] = v < 0 ? v * 32768 : v * 32767;
        this.sum += v * v;
        if (this.n === ${CHUNK}) {
          this.port.postMessage({ pcm: this.out.buffer, rms: Math.sqrt(this.sum / ${CHUNK}) }, [this.out.buffer]);
          this.out = new Int16Array(${CHUNK}); this.n = 0; this.sum = 0;
        }
        this.t += this.ratio;
      }
      this.t -= 1;
      this.prev = cur;
    }
    return true;
  }
}
registerProcessor("redstone-pcm", RedstonePcm);
`;

/** The last 48 loudness values, 0 to 1, newest last. The wave reads this on each animation frame. */
export const dictationLevels: number[] = Array(48).fill(0);

interface Start {
  conversationId: string | null;
  settings: TurnSettings;
  /** Called once with the finished text (empty if nothing was heard). */
  onFinal: (text: string) => void;
}

interface DictationState {
  active: boolean;
  finishing: boolean;
  /** Everything heard so far; the first `stable` code points are settled, the rest may still change. */
  heard: string;
  stable: number;
  startedAt: number;
  start: (opts: Start) => Promise<void>;
  stop: () => void;
  cancel: () => void;
}

let session: {
  ws: WebSocket;
  ctx: AudioContext;
  stream: MediaStream;
  onFinal: (text: string) => void;
  done: boolean;
  timer?: ReturnType<typeof setTimeout>;
} | null = null;
// A start waits on the mic (and the permission prompt) before it has a session. `starting` keeps a second tap from
// starting a second one meanwhile, and cancel() bumps `attempt` so a start that is no longer wanted gives up.
let starting = false;
let attempt = 0;

export class DictationError extends Error {}

export const useDictation = create<DictationState>()((set, get) => {
  /** Ends session `s` (and only that one), handing its text to its own onFinal unless cancelled (null). */
  function finish(s: typeof session, text: string | null) {
    if (!s || s.done) return;
    s.done = true;
    clearTimeout(s.timer);
    s.stream.getTracks().forEach((t) => t.stop());
    void s.ctx.close().catch(() => undefined);
    if (s.ws.readyState <= WebSocket.OPEN) s.ws.close();
    if (session === s) {
      session = null;
      dictationLevels.fill(0);
      set({ active: false, finishing: false, heard: "", stable: 0 });
    }
    if (text !== null) s.onFinal(text.trim());
  }

  return {
    active: false,
    finishing: false,
    heard: "",
    stable: 0,
    startedAt: 0,

    async start(opts) {
      if (get().active || starting) return;
      starting = true;
      try {
        await begin(opts, ++attempt);
      } finally {
        starting = false;
      }
    },

    stop() {
      const s = session;
      if (!s || get().finishing) return;
      set({ finishing: true });
      if (s.ws.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify({ t: "stop" }));
      // The clean-up takes about a second; don't wait forever on it.
      s.timer = setTimeout(() => finish(s, get().heard), 10_000);
      if (s.ws.readyState !== WebSocket.OPEN && s.ws.readyState !== WebSocket.CONNECTING) finish(s, get().heard);
    },

    cancel() {
      const s = session;
      if (!s) {
        attempt++; // a start still waiting on the mic gives up
        return;
      }
      if (s.ws.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify({ t: "cancel" }));
      finish(s, null);
    },
  };

  async function begin({ conversationId, settings, onFinal }: Start, ticket: number) {
    if (!navigator.mediaDevices?.getUserMedia) throw new DictationError("This browser can't record from a microphone here.");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (e) {
      const denied = e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "SecurityError");
      throw new DictationError(denied ? "Allow microphone access for this site to dictate." : "No microphone was found.");
    }
    if (ticket !== attempt) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const ctx = new AudioContext();
    // Safari starts a context made after an await suspended.
    void ctx.resume().catch(() => undefined);
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    try {
      await ctx.audioWorklet.addModule(url);
    } catch {
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
      throw new DictationError("This browser can't process microphone audio.");
    } finally {
      URL.revokeObjectURL(url);
    }
    if (ticket !== attempt) {
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close().catch(() => undefined);
      return;
    }
    const node = new AudioWorkletNode(ctx, "redstone-pcm");
    ctx.createMediaStreamSource(stream).connect(node);

    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/voice/dictate`);
    ws.binaryType = "arraybuffer";
    const pending: ArrayBuffer[] = [];
    session = { ws, ctx, stream, onFinal, done: false };
    const mine = session;
    let heard = "";

    node.port.onmessage = (e: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
      if (mine.done) return;
      const db = 20 * Math.log10(Math.max(e.data.rms, 1e-5));
      dictationLevels.push(Math.max(0, Math.min(1, (db + 55) / 40)));
      dictationLevels.shift();
      if (get().finishing) return;
      if (ws.readyState === WebSocket.OPEN) ws.send(e.data.pcm);
      else pending.push(e.data.pcm);
    };
    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          t: "hello",
          ...(conversationId ? { conversationId } : {}),
          settings,
        }),
      );
      for (const p of pending.splice(0)) ws.send(p);
      if (get().finishing) ws.send(JSON.stringify({ t: "stop" }));
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== "string") return;
      let msg: { t?: string; text?: string; stable?: number };
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (msg.t === "partial" && typeof msg.text === "string") {
        heard = msg.text;
        const stable = typeof msg.stable === "number" ? msg.stable : [...msg.text].length;
        if (mine === session) set({ heard, stable });
      } else if (msg.t === "final") {
        finish(mine, typeof msg.text === "string" ? msg.text : heard);
      }
    };
    ws.onclose = () => {
      // Closed before a final (refused, or the connection dropped): keep what was heard.
      if (!mine.done) finish(mine, heard);
    };
    set({
      active: true,
      finishing: false,
      heard: "",
      stable: 0,
      startedAt: Date.now(),
    });

  }
});

/** Joins dictated text onto what was already in the box. */
export function appendDictation(base: string, text: string): string {
  if (!text) return base;
  if (!base.trim()) return text;
  return /\s$/.test(base) ? base + text : `${base} ${text}`;
}
