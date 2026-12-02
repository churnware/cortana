import { expect, test } from "bun:test";
import { effortOf } from "../src/api/anthropic.ts";
import { toCore as openaiToCore } from "../src/api/openai.ts";
import { createEngine } from "../src/core/engine.ts";
import { effortFromBudget, normalizeEffort, resolveModel, slug, type ModelInfo } from "../src/core/models.ts";
import { renderPrompt } from "../src/core/prompt.ts";
import { MockBackend } from "./mock.ts";

const gpt = { label: "GPT", provider: "OpenAI", testId: "gptSubMenuModelTrigger-OpenAI" };
const CATALOG: ModelInfo[] = [
  { id: "auto", label: "Auto", kind: "mode", testId: "gptSubMenuModelTrigger-Magic" },
  { id: "quick-response", label: "Quick response", kind: "mode", testId: "gptSubMenuModelTrigger-Chat" },
  { id: "think-deeper", label: "Think deeper", kind: "mode", testId: "gptSubMenuModelTrigger-Reasoning" },
  { id: "gpt-6", label: "GPT-6", kind: "model", testId: gpt.testId, group: gpt },
  { id: "gpt-6.2-sol", label: "GPT-6.2 Sol", kind: "model", testId: gpt.testId, group: gpt },
];

test("slugs keep version dots", () => {
  expect(slug("GPT-6.2 Sol")).toBe("gpt-6.2-sol");
  expect(slug("Quick response")).toBe("quick-response");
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

test("explicit model ids win, even with effort", () => {
  expect(resolveModel("gpt-6.2-sol", "high", CATALOG).model?.id).toBe("gpt-6.2-sol");
  expect(resolveModel("GPT-6", undefined, CATALOG).model?.id).toBe("gpt-6");
});

test("alias and unknown names use the default, Think deeper for medium/high effort", () => {
  const policy = { model: "gpt-6.2-sol" };
  expect(resolveModel("cortana", undefined, CATALOG, policy).model?.id).toBe("gpt-6.2-sol");
  expect(resolveModel("claude-haiku-4-5", "low", CATALOG, policy).model?.id).toBe("gpt-6.2-sol");
  expect(resolveModel("cortana", "medium", CATALOG, policy).model?.id).toBe("think-deeper");
  expect(resolveModel("cortana", "high", CATALOG, { ...policy, thinkDeeperOnEffort: false }).model?.id).toBe("gpt-6.2-sol");
  // a default the plan doesn't offer falls back to Auto
  expect(resolveModel("cortana", undefined, CATALOG, { model: "gpt-9" }).model?.id).toBe("auto");
  expect(resolveModel("cortana", "high", []).model).toBeUndefined();
});

test("effort is stated in the opening prompt only when given", () => {
  const base = { model: "m", system: "", tools: [], toolChoice: "auto" as const, messages: [{ role: "user" as const, content: "hi" }] };
  expect(renderPrompt({ ...base, effort: "high" })).toContain("Effort: high.");
  expect(renderPrompt(base)).not.toContain("Effort:");
});

test("engine selects the model per chat and starts a fresh chat when it changes", async () => {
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
  await engine.complete(req([{ role: "user", content: "a" }]));
  await engine.complete(req([{ role: "user", content: "a" }, { role: "assistant", content: "one" }, { role: "user", content: "b" }]));
  await engine.complete(
    req([{ role: "user", content: "a" }, { role: "assistant", content: "one" }, { role: "user", content: "b" }, { role: "assistant", content: "two" }, { role: "user", content: "c" }], "cortana", "high"),
  );
  expect(backend.chats.map((c) => [c.model, c.fresh])).toEqual([
    ["gpt-6.2-sol", true],
    ["gpt-6.2-sol", false],
    ["think-deeper", true],
  ]);
  expect(engine.models().map((m) => m.id)).toEqual(["cortana", ...CATALOG.map((m) => m.id)]);
  expect(engine.models()[0]!.name).toBe("Copilot (GPT-6.2 Sol)");
});
