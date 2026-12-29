# Redstone

Private chat with the models on John's PC (Ollama), on the web at redstone.deoxylabs.com and as a native iOS app.

## What it does

- Streams replies from any installed Ollama model, or an online model such as GLM 5.4 on Amazon Bedrock, with the
  model's reasoning shown as it thinks.
- Web search, page reading and photo search as tools the model calls itself (Brave Search), with numbered citations.
- Image generation through the local ComfyUI (Z-Image base for photographs, turbo for speed), started on demand.
- Coding: syntax-highlighted code blocks with file paths, a code panel (search, folding, versions of a file and the
  changes between them, HTML preview), file and whole-folder attachments.
- Chats live on the server (SQLite), so the browser and the iPhone share them. A reply keeps running on the server if
  the page reloads or the phone locks; the client re-attaches and replays it. Only Stop ends a reply early.

## Layout

| Path | What |
| --- | --- |
| `src/server` | Server code: Ollama client, tool-calling loop (`agent.ts`), turns (`turns.ts`), storage (`store.ts`), ComfyUI (`comfy.ts`), web tools, auth |
| `src/app/api` | Route handlers: `conversations`, `conversations/[id]/turns`, `turns/[id]`, `attachments`, `settings`, `models`, `image-proxy`, `comfy-output`, `auth`, `import` |
| `src/components`, `src/lib` | Web client (Fluent UI v9) |
| `ios` | SwiftUI app; `xcodegen generate` makes the Xcode project from `project.yml` |

## Running

```powershell
npm install
npm run build
npm start            # port from PORT, default 3000
```

Environment (`.env.production`, never committed): `REDSTONE_AUTH_SECRET` (32+ chars), `BRAVE_SEARCH_API_KEY`,
optional `OLLAMA_API_KEY`, `REDSTONE_OLLAMA_URL` (default http://127.0.0.1:11434; a machine-wide `OLLAMA_HOST=0.0.0.0` is
ignored), `REDSTONE_DATA_DIR` (default `D:\OLLAMA_HOST\redstone-data`), `COMFYUI_URL`, `COMFYUI_TASK`
(scheduled task that starts ComfyUI, default "Redstone ComfyUI"), `COMFYUI_OUTPUT_DIR`.

## Online models

Besides the Ollama models, the model list can offer models from online services that speak the OpenAI Chat
Completions API: Gemini on Google Cloud's Vertex AI (`gemini-3.8-flash:vertex`, `gemini-3.5-flash-lite:vertex`), GLM
5.4 on OpenRouter or Amazon Bedrock, six models on Venice (`glm-5.4:venice` and others, all ones Venice runs with no
data retention; key file `keys\venice.key`), and others the same way. Vertex AI signs in with a service-account key (the JSON
key file Google gives, saved as `keysertex-sa.json`; its account needs only the Vertex AI User role), which also
names the project; it bills the Cloud project.
`config/models.json` lists each provider (address, models, think levels and how they map to the service's
`reasoning_effort`) and is read live. Keys never go in it: `deploy\set-provider-key.ps1` asks for one with hidden
typing and saves it to `keys\<provider>.key` in the data folder, readable only by John, SYSTEM and Administrators
(or set the environment variable the provider names in `keyEnv`). A provider without a key is left out of the list.
`src/server/providers.ts` sends those chats on; `src/server/openai-compat.ts` translates requests and streams (checks:
`node --test scripts/openai-compat-test.ts`). Live voice's quick turn checks stay on the local helper model
(`localHelper`); the reply itself comes from the online model. The service log has a line per request with its token
counts.

## API for native clients

`POST /api/auth/login` with header `X-Redstone-Client: ios` returns `{ token }`; send it as `Authorization: Bearer`.
Turns stream NDJSON events (see `TurnEvent` in `src/lib/types.ts`); the server sends a blank line every 15 s.
