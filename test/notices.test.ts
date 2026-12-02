import { expect, test } from "bun:test";
import { splitModelLimit } from "../src/browser/selectors.ts";

const NOTICE = "You've used today's GPT 6.2 Sol access. You are now using Auto. GPT 6.2 Sol will be available again tomorrow.";

test("a reply that is only the model-limit notice", () => {
  expect(splitModelLimit(NOTICE)).toEqual({ model: "GPT 6.2 Sol", rest: "" });
  expect(splitModelLimit(`  ${NOTICE.replace("'", "’")}\n`)).toEqual({ model: "GPT 6.2 Sol", rest: "" });
});

test("the notice ahead of Auto's actual answer is stripped", () => {
  expect(splitModelLimit(`${NOTICE}\n\nHere is the fix.\n\nMore.`)).toEqual({ model: "GPT 6.2 Sol", rest: "Here is the fix.\n\nMore." });
});

test("ordinary replies are left alone", () => {
  expect(splitModelLimit("Running it.")).toBeNull();
  expect(splitModelLimit(`Copilot said: ${NOTICE}`)).toBeNull();
});
