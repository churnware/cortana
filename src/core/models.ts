/**
 * Copilot's model picker, harness-neutral: the choices it offers, how a requested model name and
 * reasoning effort map onto one of them, and how effort is phrased in the prompt.
 *
 * Copilot offers modes (Auto, Quick response, Think deeper) and specific models (e.g. GPT-6.2 Sol
 * under a "GPT" submenu) as ONE radio group: choosing Think deeper unselects a specific model.
 * The choice resets to Auto in every new chat, so the driver re-applies it per chat.
 */

export type Effort = "low" | "medium" | "high";

export interface ModelInfo {
  /** API-facing id, e.g. "gpt-6.2-sol", "think-deeper". */
  id: string;
  /** Text Copilot shows, e.g. "GPT-6.2 Sol". */
  label: string;
  description?: string;
  /** "mode" = Auto / Quick response / Think deeper; "model" = a named model in a submenu. */
  kind: "mode" | "model";
  /** data-testid of the radio item (shared by every model of a submenu). */
  testId: string;
  /** Submenu that holds the item, if any (e.g. { label: "GPT", provider: "OpenAI" }). */
  group?: { label: string; provider?: string; testId: string };
}

/** The id clients send to mean "whatever cortana is configured to use". */
export const DEFAULT_MODEL_ID = "cortana";
/** Copilot's own default: it routes each message itself. */
export const AUTO_ID = "auto";
/** data-testid suffixes of the mode items (stable across UI languages, unlike their labels). */
export const MODE_TESTID = { auto: "Magic", quick: "Chat", deeper: "Reasoning" } as const;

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
  /** Id used for the "cortana" alias and unknown names. Default: Copilot's Auto. */
  model?: string;
  /** With the default model, medium/high effort selects Think deeper instead. Default true. */
  thinkDeeperOnEffort?: boolean;
}

export interface Resolved {
  model?: ModelInfo;
  /** Why this choice, for the log. */
  why: string;
}

/**
 * Pick the Copilot choice for a request. A model named explicitly is honoured as is (effort then only
 * shapes the prompt, because Copilot can't combine a named model with Think deeper). The "cortana"
 * alias, and names Copilot doesn't offer (e.g. a client's built-in Haiku id), use the configured
 * default, upgraded to Think deeper for medium/high effort.
 */
export function resolveModel(requested: string, effort: Effort | undefined, catalog: ModelInfo[], policy: ModelPolicy = {}): Resolved {
  if (!catalog.length) return { why: "no model picker" };
  const byId = (id?: string) => (id ? catalog.find((m) => m.id === id.toLowerCase()) : undefined);
  const explicit = byId(requested);
  if (explicit) return { model: explicit, why: "requested" };

  const deeper = catalog.find((m) => m.testId.endsWith(MODE_TESTID.deeper));
  if (deeper && (effort === "medium" || effort === "high") && policy.thinkDeeperOnEffort !== false)
    return { model: deeper, why: `${effort} effort` };
  const fallback = byId(policy.model) ?? byId(AUTO_ID);
  return { model: fallback, why: policy.model && byId(policy.model) ? "default" : "Copilot default" };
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
