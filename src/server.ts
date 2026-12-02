import { handleCountTokens, handleMessages } from "./api/anthropic.ts";
import { handleChatCompletions } from "./api/openai.ts";
import { json } from "./api/sse.ts";
import type { Engine } from "./core/engine.ts";
import { CopilotBusyError } from "./core/types.ts";

export interface ServerOptions {
  port: number;
  hostname?: string;
  apiKey?: string;
  log?: (msg: string) => void;
}

export function createServer(engine: Engine, opts: ServerOptions) {
  const log = opts.log ?? (() => {});
  return Bun.serve({
    port: opts.port,
    hostname: opts.hostname ?? "127.0.0.1",
    idleTimeout: 0, // Copilot turns can take minutes
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname.replace(/\/+$/, "");
      if (path === "/health" || path === "") return json({ ok: true, name: "cortana" });

      if (opts.apiKey) {
        const got = req.headers.get("x-api-key") ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
        if (got !== opts.apiKey) return json({ error: { type: "authentication_error", message: "invalid api key" } }, 401);
      }

      try {
        if (req.method === "GET" && path === "/v1/models") {
          return json({
            object: "list",
            data: engine
              .models()
              .map((m) => ({ id: m.id, object: "model", type: "model", display_name: m.name, owned_by: "cortana", created: 0 })),
          });
        }
        if (req.method === "POST" && path === "/v1/messages/count_tokens") return await handleCountTokens(req);
        if (req.method === "POST" && path === "/v1/messages") {
          log(`→ anthropic ${url.search}`);
          return await handleMessages(req, engine, log);
        }
        if (req.method === "POST" && path === "/v1/chat/completions") {
          log("→ openai");
          return await handleChatCompletions(req, engine, log);
        }
        return json({ error: { type: "not_found_error", message: `no route ${req.method} ${path}` } }, 404);
      } catch (e) {
        log(`error: ${(e as Error).message}`);
        // 529 is Anthropic's "overloaded"; OpenAI clients retry 503. Either way the client backs off and retries.
        if (e instanceof CopilotBusyError)
          return json({ error: { type: "overloaded_error", message: e.message } }, path === "/v1/messages" ? 529 : 503);
        return json({ error: { type: "api_error", message: (e as Error).message } }, 500);
      }
    },
  });
}
