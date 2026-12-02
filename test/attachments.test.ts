import { describe, expect, test } from "bun:test";
import { sessionOf as anthropicSession, toCore as anthropicToCore } from "../src/api/anthropic.ts";
import { sessionOf as openaiSession, toCore as openaiToCore } from "../src/api/openai.ts";
import { fromDataUrl, makeAttachment, pickAttachments } from "../src/core/attachments.ts";
import { createEngine } from "../src/core/engine.ts";
import type { ChatRequest, Message } from "../src/core/types.ts";
import { MockBackend } from "./mock.ts";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEklEQVR4nGP4z8CAFWEXHbQSACj/P8Fu7N9hAAAAAElFTkSuQmCC";
const PDF = Buffer.from("%PDF-1.4 fake").toString("base64");

describe("attachment naming", () => {
  test("names are stable per content and keep a given file name", () => {
    const a = makeAttachment("image/png", Buffer.from("x"));
    const b = makeAttachment("image/png", Buffer.from("x"));
    const c = makeAttachment("image/png", Buffer.from("y"));
    expect(a.name).toBe(b.name);
    expect(a.name).not.toBe(c.name);
    expect(a.name).toMatch(/^image-[a-z0-9]+\.png$/);
    expect(makeAttachment("application/pdf", Buffer.from("x"), "C:\\docs\\Q3 report.pdf").name).toMatch(/^Q3-report-[a-z0-9]+\.pdf$/);
  });

  test("data URLs decode; other URLs don't", () => {
    const a = fromDataUrl(`data:image/png;base64,${PNG}`)!;
    expect(a.mimeType).toBe("image/png");
    expect(Buffer.from(a.data).subarray(1, 4).toString()).toBe("PNG");
    expect(fromDataUrl("https://example.com/x.png")).toBeNull();
  });

  test("picks the most recent files, oldest first, capped", () => {
    const f = (n: string) => makeAttachment("image/png", Buffer.from(n));
    const msgs: Message[] = [
      { role: "user", content: "1", attachments: [f("a"), f("b")] },
      { role: "assistant", content: "ok" },
      { role: "tool", toolCallId: "t", content: "shot", attachments: [f("c")] },
      { role: "user", content: "2", attachments: [f("d")] },
    ];
    expect(pickAttachments(msgs, 3).map((a) => a.name)).toEqual([f("b"), f("c"), f("d")].map((a) => a.name));
  });
});

describe("anthropic", () => {
  test("images and documents become attachments; text documents are inlined", () => {
    const core = anthropicToCore({
      model: "m",
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } },
            { type: "document", title: "spec.pdf", source: { type: "base64", media_type: "application/pdf", data: PDF } },
            { type: "document", title: "notes", source: { type: "text", media_type: "text/plain", data: "remember the milk" } },
            { type: "text", text: "what's in these?" },
          ],
        },
      ],
    });
    const m = core.messages[0]!;
    expect(m.role).toBe("user");
    if (m.role !== "user") return;
    expect(m.attachments!.map((a) => a.mimeType)).toEqual(["image/png", "application/pdf"]);
    expect(m.attachments![1]!.name).toMatch(/^spec-[a-z0-9]+\.pdf$/);
    expect(m.content).toContain("remember the milk");
    expect(m.content).toContain("what's in these?");
  });

  test("an image-only message is kept", () => {
    const core = anthropicToCore({
      model: "m",
      messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }] }],
    });
    expect(core.messages).toHaveLength(1);
  });

  test("images inside tool results attach to the tool message", () => {
    const core = anthropicToCore({
      model: "m",
      messages: [
        { role: "user", content: "look" },
        { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.png" } }] },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "t1",
              content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }],
            },
          ],
        },
      ],
    });
    const tool = core.messages[2]!;
    expect(tool.role).toBe("tool");
    if (tool.role === "tool") expect(tool.attachments).toHaveLength(1);
  });

  test("session id from header, then metadata", () => {
    const body = { model: "m", messages: [], metadata: { user_id: JSON.stringify({ device_id: "d", session_id: "s-meta" }) } };
    const withHeader = new Request("http://x", { headers: { "x-claude-code-session-id": "s-head" } });
    expect(anthropicSession(withHeader, body)).toBe("s-head");
    expect(anthropicSession(new Request("http://x"), body)).toBe("s-meta");
    expect(
      anthropicSession(new Request("http://x"), {
        model: "m",
        messages: [],
        metadata: { user_id: "user_ab_account_cd_session_0b1c2d3e-aaaa" },
      }),
    ).toBe("0b1c2d3e-aaaa");
    expect(anthropicSession(new Request("http://x"), { model: "m", messages: [] })).toBeUndefined();
  });
});

describe("openai", () => {
  test("data-URL images and files attach; remote images stay as text", () => {
    const core = openaiToCore({
      model: "m",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "compare" },
            { type: "image_url", image_url: { url: `data:image/png;base64,${PNG}` } },
            { type: "image_url", image_url: { url: "https://example.com/cat.jpg" } },
            { type: "file", file: { filename: "spec.pdf", file_data: `data:application/pdf;base64,${PDF}` } },
          ],
        },
      ],
    });
    const m = core.messages[0]!;
    if (m.role !== "user") throw new Error("expected user");
    expect(m.attachments!.map((a) => a.mimeType)).toEqual(["image/png", "application/pdf"]);
    expect(m.content).toContain("[image at https://example.com/cat.jpg]");
  });

  test("session id from common headers or the user field", () => {
    const body = { model: "m", messages: [] };
    expect(openaiSession(new Request("http://x", { headers: { "x-session-id": "a" } }), body)).toBe("a");
    expect(openaiSession(new Request("http://x"), { ...body, user: "u" })).toBe("u");
    expect(openaiSession(new Request("http://x"), body)).toBeUndefined();
  });
});

describe("engine", () => {
  const img = (s: string) => makeAttachment("image/png", Buffer.from(s));
  const base: ChatRequest = { model: "m", system: "", tools: [], toolChoice: "auto", messages: [], session: "sess-1" };

  test("uploads files with the prompt and names them in it", async () => {
    const b = new MockBackend(["It's red."]);
    const a = img("red");
    await createEngine(b).complete({ ...base, messages: [{ role: "user", content: "colour?", attachments: [a] }] });
    expect(b.files[0]!.map((f) => f.name)).toEqual([a.name]);
    expect(b.prompts[0]).toContain(`[Attached file: ${a.name}`);
    expect(b.sessions[0]).toBe("sess-1");
  });

  test("a continued chat uploads only the new files", async () => {
    const b = new MockBackend(["first", "second"]);
    const e = createEngine(b);
    const one = img("one");
    const two = img("two");
    const msgs: Message[] = [{ role: "user", content: "a", attachments: [one] }];
    await e.complete({ ...base, messages: msgs });
    await e.complete({
      ...base,
      messages: [...msgs, { role: "assistant", content: "first" }, { role: "user", content: "b", attachments: [two] }],
    });
    expect(b.chats[1]!.fresh).toBe(false);
    expect(b.files[1]!.map((f) => f.name)).toEqual([two.name]);
    expect(b.prompts[1]).not.toContain(one.name);
  });

  test("files beyond the cap are named as no longer attached", async () => {
    const b = new MockBackend(["ok"]);
    const files = ["a", "b", "c", "d", "e", "f"].map(img);
    await createEngine(b).complete({ ...base, messages: [{ role: "user", content: "all", attachments: files }] });
    expect(b.files[0]).toHaveLength(5);
    expect(b.prompts[0]).toContain(`File ${files[0]!.name} was shared earlier and is no longer attached`);
  });

  test("changing a file breaks chat continuation", async () => {
    const b = new MockBackend(["first", "second"]);
    const e = createEngine(b);
    await e.complete({ ...base, messages: [{ role: "user", content: "a", attachments: [img("v1")] }] });
    await e.complete({
      ...base,
      messages: [
        { role: "user", content: "a", attachments: [img("v2")] },
        { role: "assistant", content: "first" },
        { role: "user", content: "b" },
      ],
    });
    expect(b.chats[1]!.fresh).toBe(true);
  });
});
