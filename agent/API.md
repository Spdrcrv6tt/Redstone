# Redstone Code API

Redstone Code is a coding and computer agent that runs on John's PC as his Windows user, with full access.
Sessions live on the PC and keep working when no app is connected; the web and iPhone apps attach to them.

```
web / iPhone ── https /api/code/* ──> Redstone server (session login + Cloudflare Access check) ──> agent host (127.0.0.1, John's user)
```

## Auth

Every `/api/code/*` request needs both:
- the normal Redstone login (session cookie in the browser, `Authorization: Bearer <token>` in the app), and
- Cloudflare Access. Browsers get it by visiting `/code` (Cloudflare shows its login). The iPhone app signs in once in a
  web view at `https://<server>/code`, reads the `CF_Authorization` cookie for the server's host, and sends it on every
  Code request as the header `cf-access-token: <value>`. It lasts about a month; on a 401 or 403 from Cloudflare
  (an HTML page or a redirect instead of JSON), sign in again.

Without a valid Access login the server answers `401 {"error": "..."}`. If Access isn't configured yet: `503`.

## Endpoints

| Method and path | Body | Answer |
|---|---|---|
| `GET /api/code/status` | | `{ online, model, user }`: is the agent host running |
| `GET /api/code/sessions` | | `{ sessions: Meta[] }`, newest first |
| `POST /api/code/sessions` | `{ cwd?, title?, think?, text? }` | `{ session: Meta }`. With `text`, work starts at once. |
| `GET /api/code/sessions/:id` | | `{ session: Meta, events: Event[] }` (saved events) |
| `POST /api/code/sessions/:id/messages` | `{ text }` | `{ session: Meta }`. Queued if it's busy. |
| `POST /api/code/sessions/:id/stop` | | `{ stopped: boolean }` |
| `GET /api/code/sessions/:id/events?from=N` | | NDJSON stream: saved events with `seq >= N`, then live ones. Reconnect with `from = last seq + 1`. |

`think` is `false`, `"low"`, `"medium"` (default) or `"high"`. `cwd` defaults to John's home folder.

### Meta

```ts
{
  id: string; title: string;
  cwd: string;        // current working folder (follows `cd`)
  startCwd: string;
  model: string; think: false | "low" | "medium" | "high"; mode: "auto";
  createdAt: number; updatedAt: number;   // ms since epoch
  status: "idle" | "running";
  todos: { content: string; status: "pending" | "in_progress" | "completed" }[];
  promptTokens?: number;                  // context used, of 65536
}
```

### Events

Saved events carry `seq` (0, 1, 2, ...); `delta` and `ping` are live only and have no `seq`. All have `at` (ms).

| `t` | Fields | Meaning |
|---|---|---|
| `user` | `text` | A message from John. |
| `delta` | `kind: "text" \| "thinking"`, `d` | Live piece of the reply being written. On attach mid-reply you first get the whole partial text as one delta. |
| `assistant` | `text`, `thinking?`, `ms`, `tokens?`, `tps?` | A finished model step. Replaces the deltas since the previous saved event. `text` may be empty when the step only called tools. |
| `tool` | `id`, `name`, `args` | A tool started. Names: `skill`, `bash`, `powershell`, `read`, `write`, `edit`, `glob`, `grep`, `todo_write`, `task`, `web_search`, `web_fetch`, `screenshot`, `computer`. |
| `tool_result` | `id`, `name`, `ok`, `output`, `meta?` | It finished. `output` is what the model saw (cut to 6000 chars). |
| `todo` | `items` | The to-do list changed (whole list). |
| `status` | `status: "idle" \| "running"` | Working or waiting for John. |
| `error` | `message` | Something failed, or `Stopped.` |
| `compacted` | `summary` | Older history was replaced by this summary to free context. |
| `ping` | | Keep-alive, every 15 s. |

`tool_result.meta` by tool:
- `bash`, `powershell`: `{ exitCode, seconds, cwd }`
- `read`: `{ path, lines }`
- `write`: `{ path, created, before, after }` (full text before and after, each cut to 40,000 chars; show a diff)
- `edit`: `{ path, line, old, new, count }` (show `old` → `new` as a diff starting at `line`)
- `todo_write`: `{ items }`

## Display suggestions

- Group a step's `tool` + `tool_result` into one row: an icon by tool, a one-line summary (`bash`: the command;
  `read`/`write`/`edit`: the file name; `grep`/`glob`: the pattern), a spinner until its result, red if `ok` is false.
  Tap to expand output or the diff.
- Show `thinking` collapsed ("Thought for 3 s").
- Show the to-do list pinned while running.
- A Stop button while `status` is `running`.
