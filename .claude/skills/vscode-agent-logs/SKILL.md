---
name: vscode-agent-logs
description: Inspect VS Code agent logs (Agents window / Copilot CLI sessions and the Copilot Chat extension log) when testing cortana as a VS Code custom endpoint. Use when a VS Code agent run through cortana misbehaves — wrong shell, silent stop, empty reply, unanswered messages, background tasks, slow or parallel requests — or when asked to check what the VS Code agent did.
---

# Checking VS Code agent logs

cortana only sees prompts and replies. What the VS Code agent actually did (tool calls, shell
output, steering messages, background shells) lives in VS Code's own logs. Read those first, then
match them against cortana's side.

## Where things are (Windows paths; `~` = user home)

| What | Path |
|---|---|
| Copilot CLI session timelines (Agents window) | `~/.copilot/session-state/<sdkSessionId>/events.jsonl` |
| Session title/cwd | `~/.copilot/session-state/<id>/workspace.yaml` |
| Copilot CLI process logs (MCP, runtime warnings) | `~/.copilot/logs/process-*.log` |
| Copilot Chat extension log (one `ccreq` line per model request) | `%APPDATA%/Code/logs/<latest>/window*/exthost/GitHub.copilot-chat/GitHub Copilot Chat.log` |
| Agents-window settings (default shell, BYOK, approvals) | `%APPDATA%/Code/User/globalStorage/agent-host-config.json` |
| Agents session ↔ model mapping (SQLite, copy before reading) | `%APPDATA%/Code/User/globalStorage/agent-host.db` (`chats_v2.provider_data`) |
| cortana prompts/replies (only with `CORTANA_DEBUG=1`) | `~/.cortana/debug/*-prompt.md`, `*-reply.md` |

## Workflow

1. Run the summary script (Bun, read-only):

   ```bash
   bun .claude/skills/vscode-agent-logs/scripts/agentlogs.ts list
   bun .claude/skills/vscode-agent-logs/scripts/agentlogs.ts show latest
   bun .claude/skills/vscode-agent-logs/scripts/agentlogs.ts chatlog
   bun .claude/skills/vscode-agent-logs/scripts/agentlogs.ts config
   ```

   `show` prints user/agent messages, tool calls and results, and a **problems** section (empty
   agent messages, failed tools / non-zero exits, denied permissions, background shells still
   running). Add `--full` for untruncated text or `--since HH:MM` to skip ahead. Session ids can be
   given by prefix.

2. Check the gateway is alive before blaming it:
   `curl -s -m 90 http://127.0.0.1:4141/v1/chat/completions -H "content-type: application/json" -d '{"model":"cortana","messages":[{"role":"user","content":"Reply with just: pong"}]}'`
   (use the port and model the user is serving; check `netstat -ano | grep :4141` for open connections).

3. If a reply looks wrong (empty, mangled code, missing brackets), ask the user to restart the
   gateway with `CORTANA_DEBUG=1` and reproduce; compare `~/.cortana/debug/*-reply.md` with what the
   agent received in `events.jsonl` to tell whether Copilot or cortana altered it.

## Known patterns

- **Agent uses PowerShell, not bash**: on Windows Copilot CLI exposes `powershell` /
  `read_powershell` tools, driven by `defaultShell` in `agent-host-config.json`. That is client
  configuration, not cortana; the model never had a bash tool. `show` and `config` print a brief
  notice when it is pwsh. When they do, mention it in one line and **offer** to switch it to Git Bash
  (the path the notice suggests); change `defaultShell` only after the user says yes, editing just
  that key, and tell them to restart the Agents window.
- **Background task never reacts / chat unanswered**: Copilot CLI wakes the agent only when a
  background shell *exits*, not on new output. A long-running listener needs a "wait for one event,
  print, exit" loop so each event triggers a turn. No new `ccreq` lines in the chat log means VS Code
  never called cortana.
- **Agent stops without a word**: an assistant message with empty content and no tool calls. cortana
  re-asks Copilot once on empty replies; if it still happens, capture with `CORTANA_DEBUG=1`.
- **Overlapping `ccreq` durations**: VS Code sent parallel requests (steering messages, utility
  calls). cortana serialises them on one Copilot tab, so later ones wait.
- **`[Type]::Member` lost in PowerShell scripts** (e.g. `:EscapeDataString`): likely stripped by
  Copilot's reply rendering; confirm with a debug capture.

## Rules

- Read-only by default: never edit VS Code / Copilot state files or the agent-host DB. The one
  exception is `defaultShell` in `agent-host-config.json`, and only with the user's explicit yes.
- Tool output in these logs can contain session tokens, invite codes or cookies; summarise, don't
  paste them into chat, commits or issues.
