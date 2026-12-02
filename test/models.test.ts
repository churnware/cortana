import { expect, test } from "bun:test";
import { effortOf } from "../src/api/anthropic.ts";
import { toCore as openaiToCore } from "../src/api/openai.ts";
import { createEngine } from "../src/core/engine.ts";
import { bareId, effortFromBudget, normalizeEffort, publicId, resolveModel, slug, type ModelInfo } from "../src/core/models.ts";
import { renderPrompt } from "../src/core/prompt.ts";
import { MockBackend } from "./mock.ts";

const gpt = { label: "GPT", provider: "OpenAI", testId: "gptSubMenuModelTrigger-OpenAI" };
const CATALOG: ModelInfo[] = [
  { id: "gpt-6", label: "GPT-6", testId: gpt.testId, group: gpt },
  { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", testId: gpt.testId, group: gpt },
];

test("slugs keep version dots", () => {
  expect(slug("GPT-6.2 Sol")).toBe("gpt-6.2-sol");
  expect(slug("Claude Sonnet 5")).toBe("claude-sonnet-5");
});

test("effort vocabularies", () => {
  expect(normalizeEffort("minimal")).toBe("low");
  expect(normalizeEffort("xhigh")).toBe("high");
  expect(normalizeEffort("max")).toBe("high");
  expect(normalizeEffort("bogus")).toBeUndefined();
  expect(effortFromBudget(4_000)).toBe("low");
  expect(effortFromBudget(10_000)).toBe("medium");
  expect(effortFromBudget(31_999)).toBe("high");
  expect(effortOf({ output_config: { effort: "high" }, thinking: { type: "enabled", budget_tokens: 1_024 } })).toBe("high");
  expect(effortOf({ thinking: { type: "enabled", budget_tokens: 10_000 } })).toBe("medium");
  expect(effortOf({ thinking: { type: "disabled" } })).toBeUndefined();
  expect(openaiToCore({ model: "m", messages: [], reasoning_effort: "low" }).effort).toBe("low");
  expect(openaiToCore({ model: "m", messages: [], reasoning: { effort: "high" } }).effort).toBe("high");
});

test("explicit model ids win", () => {
  expect(resolveModel("gpt-6.2-sol", CATALOG, { model: "gpt-6" }).model?.id).toBe("gpt-6.2-sol");
  expect(resolveModel("GPT-6", CATALOG).model?.id).toBe("gpt-6");
});

test("ct- ids and bare ids name the same model", () => {
  expect(resolveModel("ct-gpt-6.2-sol", CATALOG, { model: "gpt-6" }).model?.id).toBe("gpt-6.2-sol");
  expect(resolveModel("CT-GPT-6", CATALOG).model?.id).toBe("gpt-6");
  expect(resolveModel("cortana", CATALOG, { model: "ct-gpt-6.2-sol" }).model?.id).toBe("gpt-6.2-sol");
  expect(publicId("gpt-6")).toBe("ct-gpt-6");
  expect(publicId("ct-gpt-6")).toBe("ct-gpt-6");
  expect(bareId("ct-gpt-6")).toBe("gpt-6");
});

test("alias and unknown names use the default, else the first named model", () => {
  expect(resolveModel("cortana", CATALOG, { model: "gpt-6.2-sol" }).model?.id).toBe("gpt-6.2-sol");
  expect(resolveModel("claude-haiku-4-5", CATALOG, { model: "gpt-6.2-sol" }).model?.id).toBe("gpt-6.2-sol");
  // a name the picker doesn't offer falls back to the default
  expect(resolveModel("think-deeper", CATALOG, { model: "gpt-6.2-sol" }).model?.id).toBe("gpt-6.2-sol");
  expect(resolveModel("cortana", CATALOG, { model: "gpt-9" }).model?.id).toBe("gpt-6");
  expect(resolveModel("cortana", CATALOG).model?.id).toBe("gpt-6");
  expect(resolveModel("cortana", []).model).toBeUndefined();
});

test("Copilot's top-level choices can be requested like any model, but are never the fallback", () => {
  const top = { label: "Copilot", provider: "Microsoft", testId: "" };
  const all: ModelInfo[] = [
    ...CATALOG,
    { id: "auto", label: "Auto", testId: "gptSubMenuModelTrigger-Magic", group: top, topLevel: true },
    { id: "think-deeper", label: "Think deeper", testId: "gptSubMenuModelTrigger-Reasoning", group: top, topLevel: true },
  ];
  expect(resolveModel("ct-think-deeper", all, { model: "gpt-6.2-sol" }).model?.label).toBe("Think deeper");
  expect(resolveModel("ct-auto", all).model?.id).toBe("auto");
  expect(resolveModel("cortana", all).model?.id).toBe("gpt-6");
});

test("effort is stated in the opening prompt only when given", () => {
  const base = { model: "m", system: "", tools: [], toolChoice: "auto" as const, messages: [{ role: "user" as const, content: "hi" }] };
  expect(renderPrompt({ ...base, effort: "high" })).toContain("Effort: high.");
  expect(renderPrompt(base)).not.toContain("Effort:");
});

test("engine selects the model per chat; effort never changes it; a model change starts a fresh chat", async () => {
  const backend = new MockBackend(["one", "two", "three"]);
  backend.catalog = CATALOG;
  const engine = createEngine(backend, { models: { model: "gpt-6.2-sol" } });
  const req = (messages: { role: "user" | "assistant"; content: string }[], model = "cortana", effort?: "high") => ({
    model,
    system: "",
    tools: [],
    toolChoice: "auto" as const,
    messages,
    ...(effort ? { effort } : {}),
  });
  const a = { role: "user" as const, content: "a" };
  const one = { role: "assistant" as const, content: "one" };
  const b = { role: "user" as const, content: "b" };
  await engine.complete(req([a]));
  await engine.complete(req([a, one, b], "cortana", "high"));
  await engine.complete(req([a, one, b, { role: "assistant", content: "two" }, { role: "user", content: "c" }], "gpt-6"));
  expect(backend.chats.map((c) => [c.model, c.fresh])).toEqual([
    ["gpt-6.2-sol", true],
    ["gpt-6.2-sol", false],
    ["gpt-6", true],
  ]);
  expect(engine.models().map((m) => m.id)).toEqual(["cortana", "ct-gpt-6", "ct-gpt-6.2-sol"]);
  expect(engine.models().map((m) => m.name)).toEqual(["CT Copilot (GPT-6.2 Sol)", "CT GPT-6", "CT GPT-6.2 Sol"]);
});
