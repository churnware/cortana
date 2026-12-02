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

cortana is a local gateway that drives `copilot.cloud.microsoft/chat` with Playwright and serves it
as an Anthropic Messages API (`/v1/messages`) and an OpenAI Chat Completions API
(`/v1/chat/completions`). Copilot has no tool calling, so cortana emulates it through a prompt
protocol and parses the replies back into real tool calls that your harness runs as usual.

## Install

Needs Microsoft Edge (or set `CORTANA_CHANNEL`). The installer fetches [Bun](https://bun.sh) if
it's missing.

**Windows** (PowerShell)

```powershell
irm https://raw.githubusercontent.com/churnware/cortana/main/install.ps1 | iex
```

**Linux / macOS**

```sh
curl -fsSL https://raw.githubusercontent.com/churnware/cortana/main/install.sh | bash
```

<details>
<summary>From source</summary>

```sh
git clone https://github.com/churnware/cortana && cd cortana
bun install
bun link          # puts `cortana` on PATH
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

## Add to Your Harness

> [!TIP]
> `pi` is recommended: its lean system prompt runs into Copilot's limits much less.

`install` adds cortana's models to a client's model picker; `launch` wires one in for a single run.

```sh
cortana install             # list targets
cortana install pi          # or opencode, vscode
cortana launch claude       # start the gateway if needed and run a client
```

An installed client doesn't start the gateway, so run it first:

```sh
cortana serve
```

<details>
<summary>Connecting manually</summary>

The gateway listens on `http://127.0.0.1:4141`.

**Claude Code**

```sh
ANTHROPIC_BASE_URL=http://127.0.0.1:4141 ANTHROPIC_AUTH_TOKEN=cortana ANTHROPIC_MODEL=cortana ANTHROPIC_SMALL_FAST_MODEL=cortana claude
```

**OpenAI-compatible clients**: base URL `http://127.0.0.1:4141/v1`, model `cortana`.

</details>

## Models

Cortana reads the models your plan offers from Copilot's picker. Copilot's own **Auto**, **Quick
response** and **Think deeper** are offered too (`ct-auto`, …); when a named model's daily allowance
runs out, Cortana falls back to Auto until the next day.

```sh
cortana models                 # list models; ● marks the default
cortana model ct-gpt-6.2-sol   # set the default
```

## Configure

Run `cortana help` for all flags. The main settings:

| | Default | |
|---|---|---|
| **`--port`**, `CORTANA_PORT` | `4141` | |
| **`-m, --model`**, `CORTANA_MODEL` | saved default | Copilot model behind the `cortana` alias |
| **`CORTANA_API_KEY`** | unset | require this key (`x-api-key` or bearer) |
| **`CORTANA_CHANNEL`** | `msedge` | `msedge`, `chrome` or `chromium` |
| **`CORTANA_HOME`** | `~/.cortana` | browser profile, session, `config.json` |
| **`CORTANA_DEBUG`** | unset | dump prompts and replies to `~/.cortana/debug` |

Documents in requests are uploaded to your OneDrive under `cortana/<session id>/`; images are sent
inline. cortana switches Copilot's Work IQ off (`CORTANA_WORK_IQ=1` keeps it on).

## Limits

- One Copilot reply at a time; requests queue, and each tool round trip takes ~5–30 s.
- Reasoning effort is passed as a request in the prompt; Copilot may ignore it.
- Token counts are estimates.

## Development

`bun test` runs the tests. Copilot DOM selectors live in `src/browser/selectors.ts`; when the UI
changes, `bun run probe` records the page again, and `cortana doctor` confirms the fix.
