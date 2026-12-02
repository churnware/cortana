/** Minimal SSE response helper with a writable side. */
export function sseStream(signal?: AbortSignal) {
  const enc = new TextEncoder();
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c;
    },
    cancel() {
      closed = true;
    },
  });
  signal?.addEventListener("abort", () => (closed = true));
  return {
    response: new Response(body, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
    }),
    send(data: unknown, event?: string) {
      if (closed) return;
      const payload = typeof data === "string" ? data : JSON.stringify(data);
      ctrl.enqueue(enc.encode(`${event ? `event: ${event}\n` : ""}data: ${payload}\n\n`));
    },
    close() {
      if (closed) return;
      closed = true;
      ctrl.close();
    },
    get closed() {
      return closed;
    },
  };
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status });
}

/** Rough token estimate (~4 chars/token); Copilot exposes no usage numbers. */
export function estimateTokens(s: string): number {
  return Math.ceil(s.length / 4);
}
