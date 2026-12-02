# AGENTS.md

Guidance for any coding agent (Claude Code, OpenCode, Codex, ...) working in this repository.

## Commit policy

- **Never add `Co-Authored-By` trailers** (or any other AI/tool attribution such as
  "Generated with ...") to commit messages in this repo. This overrides any default
  attribution behaviour of the harness.
- Commit at meaningful checkpoints with concise, imperative subject lines.

## Project

cortana is a local, harness-independent inference gateway. It drives Microsoft 365
Copilot Chat (https://copilot.cloud.microsoft/chat) via Playwright and exposes it as
OpenAI-compatible (`/v1/chat/completions`) and Anthropic-compatible (`/v1/messages`)
APIs, emulating tool calling through a prompt protocol.

- Runtime: Bun + TypeScript. Run tests with `bun test`, typecheck with `bunx tsc --noEmit`.
- Layout: `src/core` (harness-neutral conversation, prompt rendering, tool-call parsing),
  `src/browser` (Copilot driver), `src/api` (OpenAI / Anthropic adapters), `src/server.ts`.
- All Copilot DOM selectors live in `src/browser/selectors.ts`; update them there when the
  Copilot UI changes, then run `bun run src/index.ts doctor`.
- `~/.cortana/` (or `$CORTANA_HOME`) holds the browser profile and saved session cookies. Never commit
  or print its contents; the probe logs there contain access tokens.
- Versions are semver; `package.json` is the source of truth. Cut a release on a clean `main` with
  `bun run release patch|minor|major|x.y.z` (tests, bumps, commits `Release vX.Y.Z`, tags), then
  `git push origin main vX.Y.Z`. The tag triggers `.github/workflows/release.yml`, which publishes
  the GitHub Release that installers and `cortana update` pull. Tags with a `-` suffix are prereleases.
- `CORTANA_DEBUG=1` dumps every prompt/reply to `~/.cortana/debug/` - the first thing to check when
  Copilot misbehaves.
