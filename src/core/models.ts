/**
 * Copilot's model picker, harness-neutral: the named models it offers, how a requested model name
 * maps onto one of them, and how reasoning effort is phrased in the prompt.
 *
 * The picker also offers routing modes (Auto, Quick response, Think deeper). cortana never uses
 * them: which model they run is opaque and varies, so it always selects a named model (e.g.
 * GPT-6.2 Sol, in a "GPT" submenu). The picker resets in every new chat, so the driver selects the
 * model again each time it opens one.
 */

export type Effort = "low" | "medium" | "high";

export interface ModelInfo {
  /** API-facing id, e.g. "gpt-6.2-sol". */
  id: string;
  /** Text Copilot shows, e.g. "GPT-6.2 Sol". */
  label: string;
  description?: string;
  /** data-testid of the radio item (shared by every model of a submenu). */
  testId: string;
  /** Submenu that holds the model (e.g. { label: "GPT", provider: "OpenAI" }). */
  group: { label: string; provider?: string; testId: string };
}

/** The id clients send to mean "whatever cortana is configured to use". */
export const DEFAULT_MODEL_ID = "cortana";

export function slug(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Map any client's effort vocabulary onto ours. */
export function normalizeEffort(v: unknown): Effort | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.toLowerCase();
  if (s === "none" || s === "minimal" || s === "low") return "low";
  if (s === "medium") return "medium";
  if (s === "high" || s === "xhigh" || s === "max") return "high";
  return undefined;
}

/** Anthropic extended-thinking budget to effort (Claude Code: think ≈ 4k, think hard ≈ 10k, ultrathink ≈ 32k). */
export function effortFromBudget(tokens: unknown): Effort | undefined {
  if (typeof tokens !== "number" || tokens <= 0) return undefined;
  return tokens < 6_000 ? "low" : tokens < 20_000 ? "medium" : "high";
}

export interface ModelPolicy {
  /** Id used for the "cortana" alias and unknown names. Default: the first model offered. */
  model?: string;
}

export interface Resolved {
  model?: ModelInfo;
  /** Why this choice, for the log. */
  why: string;
}

/**
 * Pick the model for a request: the one it names, else (for the "cortana" alias and names Copilot
 * doesn't offer, e.g. a client's built-in Haiku id) the configured default, else the first model
 * offered. Effort never changes the model; it only shapes the prompt.
 */
export function resolveModel(requested: string, catalog: ModelInfo[], policy: ModelPolicy = {}): Resolved {
  if (!catalog.length) return { why: "no named models offered" };
  const byId = (id?: string) => (id ? catalog.find((m) => m.id === id.toLowerCase()) : undefined);
  const explicit = byId(requested);
  if (explicit) return { model: explicit, why: "requested" };
  const def = byId(policy.model);
  if (def) return { model: def, why: "default" };
  return { model: catalog[0], why: policy.model ? `default ${policy.model} not offered` : "first offered" };
}

/** One line for the opening prompt. Copilot exposes no effort control, so we ask in words. */
export function effortLine(effort: Effort | undefined): string | undefined {
  switch (effort) {
    case "low":
      return "Effort: low. Please favour speed here: a short, direct answer, without lengthy deliberation.";
    case "medium":
      return "Effort: medium. Please think this through carefully before you answer.";
    case "high":
      return (
        "Effort: high. This deserves your most careful work: take your time, reason it through thoroughly, " +
        "consider edge cases, and double-check your answer before you send it."
      );
  }
  return undefined;
}
