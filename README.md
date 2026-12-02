<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="media/logo.svg">
    <img src="media/logo-light.svg" alt="cortana" width="560">
  </picture>
</p>

<p align="center"><em>Microsoft 365 Copilot Chat as a model backend for coding agents.</em></p>

<p align="center">
  <img src="media/serve.png" alt="cortana serve: the gateway online, logging Anthropic and OpenAI requests" width="100%">
</p>

<p align="center"><img src="media/divider.svg" alt="" width="100%"></p>

## How It Works

cortana is a local inference gateway. It drives `copilot.cloud.microsoft/chat` with Playwright and
serves it as two familiar APIs:

| API | Endpoint | For |
| --- | --- | --- |
| Anthropic Messages | `POST /v1/messages` | Claude Code |
| OpenAI Chat Completions | `POST /v1/chat/completions` | OpenCode, anything OpenAI-compatible |

Copilot has no tool calling, so cortana *emulates* it. The first request of a task is rendered into
one prompt containing the tool catalog, a `tool_call` protocol and the transcript. Copilot's reply
is parsed back into real `tool_use` / `tool_calls` blocks, and your harness runs the tools as usual.

Follow-ups that just extend the conversation (tool results, a new message) *continue the same
Copilot chat* and send only what's new. Anything else (edited history, another conversation, an
error) starts a fresh chat with the full prompt.

## Install

Requires [Bun](https://bun.sh) and Microsoft Edge.

```sh
bun install
bun run login     # sign in to your work account in Edge; the session lands in ~/.cortana
bun run doctor    # check sign-in and the Copilot UI hooks
bun run serve     # start the gateway on http://127.0.0.1:4141
```

<table>
  <tr>
    <td width="50%"><img src="media/login.png" alt="cortana login"></td>
    <td width="50%"><img src="media/doctor.png" alt="cortana doctor"></td>
  </tr>
</table>

## Connect

**Claude Code**

```sh
ANTHROPIC_BASE_URL=http://127.0.0.1:4141 ANTHROPIC_AUTH_TOKEN=cortana ANTHROPIC_MODEL=cortana ANTHROPIC_SMALL_FAST_MODEL=cortana claude
```

**OpenCode** (`opencode.json`)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "cortana": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "cortana",
      "options": { "baseURL": "http://127.0.0.1:4141/v1" },
      "models": { "cortana": { "name": "Copilot via cortana", "tool_call": true } }
    }
  },
  "model": "cortana/cortana"
}
```

## Commands

<p align="center">
  <img src="media/help.png" alt="cortana help" width="85%">
</p>

| Script | Runs | |
| --- | --- | --- |
| `bun run login` | `cortana login` | sign in; opens a browser window |
| `bun run serve` | `cortana serve` | start the gateway |
| `bun run doctor` | `cortana doctor` | check sign-in and Copilot UI hooks |
| | `cortana ask <prompt>` | send one prompt through the full pipeline |
| `bun run probe` | `scripts/probe.ts` | record Copilot's DOM, a11y tree and traffic to `~/.cortana/probe` |
| `bun run limit` | `scripts/limit.ts <sizes…>` | measure how much inline text Copilot actually sees |
| `bun run screenshots` | `scripts/screenshots.ts` | regenerate the logo and screenshots in `media/` |
| `bun test` | | unit tests |
| `bun run typecheck` | `tsc --noEmit` | |

## Files

Images and documents in requests are attached to the Copilot message, including images that tools
return (for example Claude Code reading a screenshot).

| | |
|---|---|
| **Images** | sent inline with the message; not saved to OneDrive |
| **Documents** (PDF, Office, …) | uploaded to your OneDrive under `cortana/<session id>/`, one folder per harness session |
| **Plain-text documents** | pasted into the prompt as text |
| **Remote URLs** | passed on as a link, not fetched |

The session id comes from Claude Code's `x-claude-code-session-id` header. OpenAI-compatible clients
can send `x-session-id`, `x-session-affinity` or the `user` field. Requests without one share a
`cortana-<start time>` folder per `serve` run. Uploads of over-long prompts (`message.md`) go to
the same folder.

A new Copilot chat gets the 5 most recent files; older ones are named in the transcript as no
longer attached. A continued chat only uploads files that are new since the last turn.

## Configure

| | Default | |
|---|---|---|
| **`--port`**, `CORTANA_PORT` | `4141` | |
| **`--host`**, `CORTANA_HOST` | `127.0.0.1` | |
| **`--headed`** | off | show the browser |
| **`--inline-limit`**, `CORTANA_INLINE_LIMIT` | `100000` | longer prompts are uploaded as a file |
| **`--chat-budget`**, `CORTANA_CHAT_BUDGET` | `150000` | chars one Copilot chat may hold before starting fresh; `0` = always fresh |
| **`CORTANA_API_KEY`** | unset | require this key (`x-api-key` or bearer) |
| **`CORTANA_HOME`** | `~/.cortana` | profile and session |
| **`CORTANA_CHANNEL`** | `msedge` | `msedge`, `chrome` or `chromium` |
| **`CORTANA_UPLOAD_DIR`** | `cortana` | OneDrive folder for uploaded documents; empty = Copilot's own uploads folder |
| **`CORTANA_DEBUG`** | unset | dump prompts, replies and attached files to `~/.cortana/debug` |
| **`NO_COLOR`** / **`FORCE_COLOR`** | unset | turn terminal colors off / on |

## Limits

- One Copilot reply at a time; requests queue.
- Every tool round trip is a full Copilot turn, typically 5–30 s.
- A fresh chat carries the whole transcript; long tool output and old file contents are shortened.
- Interleaved conversations (e.g. a harness's title request) take over the tab, so the next turn
  of the other conversation starts a fresh chat.
- Anthropic Files API references (`file_id`) can't be resolved and are replaced with a placeholder.
- Token counts are estimates.
- Copilot's safety filter can refuse a turn; the refusal is returned as plain assistant text.

## Development

UI hooks live in `src/browser/selectors.ts`. When the Copilot UI changes, run `bun run probe` to
record the page again, update the selectors, and confirm with `bun run doctor`. Use
`bun run limit` to re-check how much text Copilot accepts. Agent guidance is in
[AGENTS.md](AGENTS.md).
