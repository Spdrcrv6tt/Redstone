# Redstone Live voice protocol

Live mode is a spoken conversation with the chat model. The phone records and plays audio; the PC does
everything else: hearing (speech-to-text), deciding when you have finished talking, the reply, and the
voice. Every exchange is also an ordinary chat turn, so it shows up in the conversation like typed text.

```
iPhone ── wss /api/voice/live ──> Next server (auth, proxy) ──> voice worker (Python, 127.0.0.1:3010)
                                        ^                              |
                                        └── /api/voice, /api/conversations/:id/turns (as the user)
```

## Connection

`GET wss://<server>/api/voice/live` with `Authorization: Bearer <token>` (the same token the app uses for
the API). One socket per Live session. Text frames are JSON; binary frames are audio.

## Phone to server

| Message | When |
|---|---|
| `{"t":"hello","conversationId":"<id>","settings":{…},"voice":"alba"}` | First message. `conversationId` is the open chat, or a new lowercase UUID for a new chat (the server creates it on the first reply). `settings` is the same object the app sends with a turn (`model`, `displayName`, `systemPrompt`, `searchMode`, `imageTool`, `temperature`, `numCtx`, `think`); the server adds `spoken: true`. Live sends `think: false` unless the user picked otherwise. |
| binary | Microphone audio: 16-bit little-endian PCM, mono, 16 kHz, any frame size (20 to 40 ms is ideal). Echo-cancelled on the phone (voice processing), so the server keeps listening while it talks. Send continuously while not muted, including while the reply plays. |
| `{"t":"playing","seq":N}` | Segment `N` started playing on the phone. |
| `{"t":"played","seq":N}` | Segment `N` finished playing on the phone. With `playing`, this tells the server how much of the reply you actually heard if you interrupt. |
| `{"t":"mute","on":true}` / `false` | Mute toggled. While muted, send no audio; the server drops anything half-heard. |
| `{"t":"interrupt"}` | The user tapped to cut the reply off. |
| `{"t":"end"}` | Leaving Live. The server stops any reply in progress and closes. |

## Server to phone

| Message | Meaning |
|---|---|
| `{"t":"ready"}` | Hello accepted; models loaded. Start sending audio. |
| `{"t":"state","s":"listening"}` | Waiting for you to talk. Other states: `hearing` (you are talking), `thinking` (you finished; the reply is being written), `speaking` (reply audio is going out). |
| `{"t":"endpoint","p":0.97,"waitMs":820}` | Diagnostic: the server judged a pause. `p` is the chance you were done; `waitMs` is how long it waits for more before sending. The phone may ignore it. |
| `{"t":"user","text":"…"}` | The final, cleaned-up transcript of what you said. Replace any live partial text with it. |
| `{"t":"turn","turnId":"…","conversationId":"…"}` | The reply started as a normal chat turn. Attach the chat view to it (`GET /api/turns/:id?from=0`) so the user message and reply show up as usual. |
| `{"t":"seg","seq":N,"text":"…","sampleRate":24000}` | A sentence of the reply is about to play. The binary frames that follow are its audio: 16-bit little-endian PCM, mono, at `sampleRate`. Binary frames always belong to the latest `seg`. |
| `{"t":"seg_end","seq":N}` | No more audio for segment `N`. Send `played` when its audio finishes playing. |
| `{"t":"flush"}` | Stop playback immediately and drop queued audio (you interrupted). |
| `{"t":"turn_end"}` | The reply is complete and all of its audio has been sent. |
| `{"t":"error","message":"…"}` | Show it. The socket may close after it. |

## Behaviour

- **Hearing:** Silero VAD finds speech; Parakeet TDT 0.6B v3 transcribes it with punctuation and casing.
- **When to send:** at every pause the server asks two things: Smart Turn v3.2 (from the sound: intonation,
  trailing off) and the chat model itself, with the whole conversation in front of it, for the chance you
  are done. The combined chance sets the wait: about 0.6 s after a finished sentence, up to 12 s after
  "uhhh and…". Talking again inside the wait just continues the same message.
- **Transcript:** the same call to the chat model also returns a clean transcript, using the conversation
  as context: recognizer mistakes in names and terms, punctuation, hyphens, numbers, fillers.
- **Reply:** a normal turn with `spoken: true` (a spoken-style prompt). Text is spoken sentence by sentence
  as it streams, in a local neural voice (Kyutai Pocket TTS).
- **Interrupting:** talking over the reply stops it within a few hundred ms (`flush`), the stored reply is
  cut to what was actually played, and what you said becomes the next message. If you cut in before a
  word of the reply played, your previous message is taken back and joined with what you say now.

# Dictation (the mic button)

The composer's mic button turns speech into text in the message box, with no reply and no voice. Nothing is
recognized on the phone. `GET wss://<server>/api/voice/dictate` with the same `Authorization` header; one
socket per recording.

The web app can't set headers on a WebSocket, so it connects with its session cookie instead; the server takes
the cookie only when the request's `Origin` is the site itself, and hands the worker the same `Authorization`
header either way (the cookie isn't passed on). It sends the same messages, with audio resampled in the browser.

| Phone to server | When |
|---|---|
| `{"t":"hello","conversationId":"<id>","settings":{…}}` | First message. `conversationId` is the open chat (left out for a new chat or a Redstone Code session); `settings` is the typed turn's settings, so the clean-up shares the reply's cached prompt. The worker also starts loading the model. |
| binary | Microphone audio, the same format as Live (16-bit little-endian PCM, mono, 16 kHz). |
| `{"t":"stop"}` | The user tapped the mic again. |
| `{"t":"cancel"}` | Drop it (the message was sent, or Live started). |

| Server to phone | Meaning |
|---|---|
| `{"t":"ready"}` | Hello accepted. Audio sent before it is kept. |
| `{"t":"partial","text":"…","stable":42}` | Everything heard so far, raw. Each stretch of speech is transcribed at the next pause (0.35 s), while you keep talking, and the stretch still being said is transcribed again about every half second (slower if a pass takes longer), so the words show as they're said. `stable`: how many characters (Unicode code points) at the start are settled; the rest is the latest guess for the open stretch and may change. Servers before the half-second passes leave `stable` out. |
| `{"t":"final","text":"…","raw":"…"}` | After `stop`: the text cleaned up by the chat model with the conversation as context (names and terms the recognizer got wrong, punctuation, numbers, fillers), or the raw text if the clean-up failed or changed its length too much. The socket closes after it. |

Typical timing: about 1 to 1.5 s from `stop` to `final` for 10 to 30 s of speech, most of it the clean-up.
