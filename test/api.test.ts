import { afterAll, beforeAll, expect, test } from "bun:test";
import { createServer } from "../src/server.ts";
import { MockBackend } from "./mock.ts";

const backend = new MockBackend([]);
let server: ReturnType<typeof createServer>;
let base = "";

beforeAll(() => {
  server = createServer(backend, { port: 0 });
  base = `http://127.0.0.1:${server.port}`;
});
afterAll(() => server.stop(true));

const callReply = 'Checking.\n```tool_call\n{"name":"get_weather","arguments":{"city":"Oslo"}}\n```';

async function sse(res: Response) {
  const raw = await res.text();
  return raw
    .split("\n\n")
    .map((e) => e.split("\n").find((l) => l.startsWith("data: "))?.slice(6))
    .filter((d): d is string => !!d && d !== "[DONE]")
    .map((d) => JSON.parse(d));
}

const anthropicBody = (stream: boolean) => ({
  model: "cortana",
  max_tokens: 100,
  stream,
  system: [{ type: "text", text: "sys" }],
  tools: [{ name: "get_weather", description: "Weather", input_schema: { type: "object", properties: { city: { type: "string" } } } }],
  messages: [
    { role: "user", content: "weather?" },
    { role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "get_weather", input: { city: "Bergen" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "rain" }, { type: "text", text: "and Oslo?" }] },
  ],
});

test("anthropic non-streaming tool_use", async () => {
  backend.replies.push(callReply);
  const res = await fetch(`${base}/v1/messages`, { method: "POST", body: JSON.stringify(anthropicBody(false)) });
  const j = (await res.json()) as any;
  expect(j.stop_reason).toBe("tool_use");
  expect(j.content[0]).toEqual({ type: "text", text: "Checking." });
  expect(j.content[1].type).toBe("tool_use");
  expect(j.content[1].input).toEqual({ city: "Oslo" });
  expect(j.content[1].id).toStartWith("toolu_");
  const prompt = backend.prompts.at(-1)!;
  expect(prompt).toContain("[TOOL_RESULT id=toolu_1 name=get_weather]\nrain");
  expect(prompt).toContain("[USER]\nand Oslo?");
});

test("anthropic streaming event sequence", async () => {
  backend.replies.push(callReply);
  const res = await fetch(`${base}/v1/messages`, { method: "POST", body: JSON.stringify(anthropicBody(true)) });
  const evs = await sse(res);
  const types = evs.map((e) => e.type).filter((t) => t !== "ping");
  expect(types[0]).toBe("message_start");
  expect(types.at(-1)).toBe("message_stop");
  const text = evs.filter((e) => e.delta?.type === "text_delta").map((e) => e.delta.text).join("");
  expect(text).toBe("Checking.\n");
  const tool = evs.find((e) => e.type === "content_block_start" && e.content_block.type === "tool_use");
  expect(tool.index).toBe(1);
  const json = evs.find((e) => e.delta?.type === "input_json_delta");
  expect(JSON.parse(json.delta.partial_json)).toEqual({ city: "Oslo" });
  expect(evs.find((e) => e.type === "message_delta").delta.stop_reason).toBe("tool_use");
});

const openaiBody = (stream: boolean) => ({
  model: "cortana",
  stream,
  tools: [{ type: "function", function: { name: "get_weather", parameters: { type: "object", properties: { city: { type: "string" } } } } }],
  messages: [
    { role: "system", content: "sys" },
    { role: "user", content: "weather?" },
    { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"Bergen"}' } }] },
    { role: "tool", tool_call_id: "call_1", content: "rain" },
    { role: "user", content: "and Oslo?" },
  ],
});

test("openai non-streaming tool_calls", async () => {
  backend.replies.push(callReply);
  const res = await fetch(`${base}/v1/chat/completions`, { method: "POST", body: JSON.stringify(openaiBody(false)) });
  const j = (await res.json()) as any;
  expect(j.choices[0].finish_reason).toBe("tool_calls");
  expect(j.choices[0].message.content).toBe("Checking.");
  expect(JSON.parse(j.choices[0].message.tool_calls[0].function.arguments)).toEqual({ city: "Oslo" });
  expect(backend.prompts.at(-1)).toContain("[TOOL_RESULT id=call_1 name=get_weather]\nrain");
});

test("openai streaming", async () => {
  backend.replies.push("Sunny in Oslo.");
  const res = await fetch(`${base}/v1/chat/completions`, { method: "POST", body: JSON.stringify(openaiBody(true)) });
  const chunks = await sse(res);
  expect(chunks.map((c) => c.choices[0]?.delta?.content ?? "").join("")).toBe("Sunny in Oslo.");
  expect(chunks.at(-1).choices[0].finish_reason).toBe("stop");
});

test("count_tokens and models", async () => {
  const ct = (await (await fetch(`${base}/v1/messages/count_tokens`, { method: "POST", body: JSON.stringify(anthropicBody(false)) })).json()) as any;
  expect(ct.input_tokens).toBeGreaterThan(10);
  const models = (await (await fetch(`${base}/v1/models`)).json()) as any;
  expect(models.data[0].id).toBe("cortana");
});
