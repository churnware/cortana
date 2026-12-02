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
| Anthropic Messages | `POST /v1/messages` | Claude Code, pi, VS Code |
| OpenAI Chat Completions | `POST /v1/chat/completions` | OpenCode, anything OpenAI-compatible |

Copilot has no tool calling, so cortana *emulates* it. The first request of a task is rendered into
one prompt containing the tool catalog, a `tool_call` protocol and the transcript. Copilot's reply
is parsed back into real `tool_use` / `tool_calls` blocks, and your harness runs the tools as usual.

Follow-ups that just extend the conversation (tool results, a new message) *continue the same
Copilot chat* and send only what's new. Anything else (edited history, another conversation, an
error) starts a fresh chat with the full prompt.

## Install

Needs Microsoft Edge (or see `CORTANA_CHANNEL` below). The installer fetches [Bun](https://bun.sh)
if it's missing and asks before adding `cortana` to your PATH.

**Windows** (PowerShell)

```powershell
irm https://raw.githubusercontent.com/churnware/cortana/main/install.ps1 | iex
```

**Linux / macOS**

```sh
curl -fsSL https://raw.githubusercontent.com/churnware/cortana/main/install.sh | bash
```

It installs the latest [release](https://github.com/churnware/cortana/releases) to
`%LOCALAPPDATA%\cortana` or `~/.local/share/cortana`; override with `CORTANA_INSTALL_DIR`, pick a
branch or tag with `CORTANA_REF` (e.g. `main` for the bleeding edge), and skip the PATH prompt with
`CORTANA_ADD_TO_PATH=1` or `0`.

**Updating.** cortana checks GitHub for a newer release once a day and says so under the banner.
`cortana update` stops a background gateway and installs the latest release in place; your sign-in
and settings in `~/.cortana` are kept. `cortana --version` prints the installed version. Set
`CORTANA_NO_UPDATE_CHECK=1` to turn the check off; installs from a branch or a git checkout never
check.

<details>
<summary>From source</summary>

```sh
git clone https://github.com/churnware/cortana && cd cortana
bun install
bun link          # puts `cortana` on PATH; or use `bun run src/index.ts <command>`
```

</details>

Then sign in once:

```sh
cortana login     # sign in to your work account, then pick a default model
cortana doctor    # check sign-in and the Copilot UI hooks
```

<table>
  <tr>
    <td width="50%"><img src="media/login.png" alt="cortana login"></td>
    <td width="50%"><img src="media/doctor.png" alt="cortana doctor"></td>
  </tr>
</table>

## Launch

`cortana launch <client>` starts the gateway in the background if it isn't already running, waits
for Copilot to load, then runs the client wired to it. Anything after the client name is passed
through.

```sh
cortana launch              # list clients
cortana launch claude       # Claude Code
cortana launch opencode     # OpenCode
cortana launch pi           # pi
cortana launch claude -p "explain this repo"
cortana stop                # stop the background gateway
```

The background gateway keeps running between launches, so later clients start instantly. Its
output goes to `~/.cortana/serve.log`. Launch uses the same `--port`/`--host` options as
`serve`; put them before the client name.

`launch pi` loads cortana's pi extension (`~/.cortana/pi-extension.js`), which registers the
cortana provider for that run, and starts on `cortana/cortana` unless you pass `--model`.

The extension also gives pi background jobs. pi's `bash` tool waits for a command to finish and
never sees what a backgrounded one (`cmd &`, `nohup`) prints later, so a chat listener or file
watcher could never wake the agent. `background_start` runs a command and delivers its output
(or just its exit, with `wake: "exit"`) as messages that start a new turn; `background_stop` and
`background_list` manage the jobs, and they end with the session.

## Install

`launch` wires a client in for one run. `install` adds cortana's models to a client's own model
picker for good, next to whatever else it offers:

```sh
cortana install             # list targets
cortana install opencode    # provider "cortana" in ~/.config/opencode/opencode.json
cortana install pi          # provider "cortana" in ~/.pi/agent/models.json, plus extensions/cortana.js
cortana install vscode      # Custom Endpoint (Messages API) in VS Code's chatLanguageModels.json
cortana uninstall vscode    # remove it again
```

Only the cortana entry is touched; comments and the rest of each file are kept. `vscode` covers
every VS Code flavour found (Stable, Insiders, VSCodium). VS Code's Copilot agent harness lists
these models only with `chat.agentHost.byokModels.enabled` on, which `install vscode` offers to
set. On Windows, VS Code agents run commands in PowerShell by default; when Git for Windows is
installed, `install vscode` offers to switch them to Git Bash
(`terminal.integrated.agentHostProfile.windows`). Installed entries follow Copilot's model list on their own: whenever cortana reads a changed
list, or you change the default, it rewrites them.

An installed client doesn't start the gateway, so run `cortana serve` (or any `cortana launch`)
first. With `CORTANA_API_KEY` set, OpenCode and pi read the key from that variable and VS Code asks for
it once and keeps it in its secret storage; neither file holds the key.

<details>
<summary>Connecting manually</summary>

Start the gateway with `cortana serve`, then point your client at it.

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

**pi** (`~/.pi/agent/models.json`, then `pi --model cortana/cortana`)

```json
{
  "providers": {
    "cortana": {
      "baseUrl": "http://127.0.0.1:4141",
      "api": "anthropic-messages",
      "apiKey": "cortana",
      "models": [{ "id": "cortana", "name": "Copilot via cortana", "reasoning": true, "input": ["text", "image"] }]
    }
  }
}
```

</details>

## Models

cortana runs a named Copilot model (e.g. **GPT-6.2 Sol**) by default. Copilot's own choices
**Auto**, **Quick response** and **Think deeper** are offered as models too (`ct-auto`,
`ct-quick-response`, `ct-think-deeper`); which model they run is up to Copilot and varies, but they
keep working once a named model's daily allowance is used up. When Copilot says that ("You've used
today's GPT 6.2 Sol access. You are now using Auto."), cortana switches that model's requests to Auto
until the next day and retries the turn if no reply came. Which models you get depends on your plan,
so cortana reads them from the picker instead of hard-coding them:

```sh
cortana models              # the models Copilot offers you; ● marks the default
cortana model ct-gpt-6.2-sol   # set the default (saved in ~/.cortana/config.json)
cortana serve -m ct-gpt-6      # override for one run (or CORTANA_MODEL)
```

Each model is an id at `/v1/models`, so clients can switch per request. Ids carry a `ct-`
prefix and names a "CT " one (`ct-gpt-6.2-sol`, "CT GPT-6.2 Sol"), so they stay distinct from the same model
offered by another provider in the same picker; the bare id (`gpt-6.2-sol`) is accepted too. `cortana`, and any name
Copilot doesn't offer (such as a client's built-in Haiku id), means the default: your saved choice,
else the first model offered. `cortana launch` and `cortana install` put every id in OpenCode's, pi's and
VS Code's model pickers under the cortana provider. In Claude Code, `/model <id>` picks one.

Copilot resets the picker in every new chat, so cortana selects the model each time it opens one. It
never continues a chat that was started on a different model. A plan whose picker has no named
models gets Copilot's own routing.

**Reasoning effort.** Copilot has no effort control. The effort a client sends (Anthropic
`output_config.effort` or a thinking budget, OpenAI `reasoning_effort`) is stated in words at the
start of the chat. Copilot may or may not follow it. Effort never changes the model.

**Work IQ** is switched off: coding turns don't need answers grounded in your mail, files and
meetings, and the extra context only gets in the way. Copilot remembers the switch, so this also
turns it off when you use Copilot in this browser profile.

## Commands

<p align="center">
  <img src="media/help.png" alt="cortana help" width="85%">
</p>

| Command | |
| --- | --- |
| `cortana login` | sign in; opens a browser window |
| `cortana launch <client>` | start the gateway if needed, then run a client |
| `cortana stop` | stop a gateway started by `launch` |
| `cortana serve` | run the gateway in the foreground |
| `cortana doctor` | check sign-in and Copilot UI hooks |
| `cortana models` | list the models Copilot offers you |
| `cortana model [id]` | show or set the default model |
| `cortana ask <prompt>` | send one prompt through the full pipeline |

Development scripts, run from a checkout:

| Script | Runs | |
| --- | --- | --- |
| `bun run probe` | `scripts/probe.ts` | record Copilot's DOM, a11y tree and traffic to `~/.cortana/probe` |
| | `scripts/probe-models.ts`, `scripts/probe-models2.ts` | record the model picker's menus, and how choices interact and persist |
| | `scripts/probe-upload.ts`, `scripts/probe-workiq.ts` | record the upload input and "+" menu; check how the Work IQ switch persists |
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
| **`-m, --model`**, `CORTANA_MODEL` | saved default, else the first model offered | Copilot model for the `cortana` alias; see `cortana models` |
| **`--headed`** | off | show the browser |
| **`--inline-limit`**, `CORTANA_INLINE_LIMIT` | `100000` | longer prompts are uploaded as a file |
| **`--chat-budget`**, `CORTANA_CHAT_BUDGET` | `150000` | chars one Copilot chat may hold before starting fresh; `0` = always fresh |
| **`CORTANA_API_KEY`** | unset | require this key (`x-api-key` or bearer) |
| **`CORTANA_HOME`** | `~/.cortana` | profile, session, `config.json` |
| **`CORTANA_CHANNEL`** | `msedge` | `msedge`, `chrome` or `chromium` |
| **`CORTANA_UPLOAD_DIR`** | `cortana` | OneDrive folder for uploaded documents; empty = Copilot's own uploads folder |
| **`CORTANA_WORK_IQ`** | `0` | `1` keeps Copilot's Work IQ (grounding in your mail, files, meetings) on; also `"workIq": true` in `config.json` |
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
- Reasoning effort is a request in the prompt, not a setting Copilot enforces.
- Copilot's safety filter can refuse a turn; the refusal is returned as plain assistant text.

## Development

UI hooks live in `src/browser/selectors.ts`. When the Copilot UI changes, run `bun run probe` to
record the page again, update the selectors, and confirm with `bun run doctor`. Use
`bun run limit` to re-check how much text Copilot accepts. Agent guidance is in
[AGENTS.md](AGENTS.md).
