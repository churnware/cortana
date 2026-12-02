# cortana

A local inference gateway that turns **Microsoft 365 Copilot Chat** into a model backend for
coding agents. It drives `copilot.cloud.microsoft/chat` with Playwright and serves:

| API | Endpoint | For |
| --- | --- | --- |
| Anthropic Messages | `POST /v1/messages` | Claude Code |
| OpenAI Chat Completions | `POST /v1/chat/completions` | OpenCode, anything OpenAI-compatible |

Copilot has no tool calling, so cortana emulates it. Each request is rendered into one prompt
containing the tool catalog, a strict `tool_call` protocol and the transcript. Copilot's reply
is parsed back into real `tool_use` / `tool_calls` blocks. Your harness runs the tools as usual.

## Setup

Requires [Bun](https://bun.sh) and Microsoft Edge.

```bash
bun install
```

```bash
bun run login
```

`login` opens Edge so you can sign in to your work account. The session is stored in
`~/.cortana` and reused by headless runs.

```bash
bun run serve
```

```bash
bun run doctor
```

## Claude Code

```bash
ANTHROPIC_BASE_URL=http://127.0.0.1:4141 ANTHROPIC_AUTH_TOKEN=cortana ANTHROPIC_MODEL=cortana ANTHROPIC_SMALL_FAST_MODEL=cortana claude
```

## OpenCode

`opencode.json`:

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

## Configuration

| Env / flag | Default | |
| --- | --- | --- |
| `--port`, `CORTANA_PORT` | `4141` | |
| `--host`, `CORTANA_HOST` | `127.0.0.1` | |
| `--headed` | off | show the browser |
| `--inline-limit`, `CORTANA_INLINE_LIMIT` | `100000` | longer prompts are uploaded as a file |
| `CORTANA_API_KEY` | unset | require this key (`x-api-key` or bearer) |
| `CORTANA_HOME` | `~/.cortana` | profile and session |
| `CORTANA_CHANNEL` | `msedge` | `msedge`, `chrome` or `chromium` |
| `CORTANA_DEBUG` | unset | dump prompts and replies to `~/.cortana/debug` |

## Limits

- One Copilot reply at a time; requests queue.
- Every tool round trip is a full Copilot turn, typically 5–30 s.
- Each request starts a fresh Copilot chat with the whole transcript; long histories are trimmed.
- Images and documents in requests are replaced with a placeholder.
- Token counts are estimates.
- Copilot's safety filter can refuse a turn; the refusal is returned as plain assistant text.

## Development

```bash
bun test
```

UI hooks live in `src/browser/selectors.ts`. When the Copilot UI changes, run `scripts/probe.ts`
to record the page again, and use `scripts/limit.ts` to re-check how much text Copilot accepts.
