import { expect, test } from "bun:test";
import { confirmKey } from "../src/ui.ts";

test("confirm: single keys answer, Enter takes the default, others are ignored", () => {
  expect(confirmKey("y", false)).toBe(true);
  expect(confirmKey("Y", false)).toBe(true);
  expect(confirmKey("n", true)).toBe(false);
  expect(confirmKey("\x1b", true)).toBe(false);
  expect(confirmKey("\r", true)).toBe(true);
  expect(confirmKey("\r", false)).toBe(false);
  expect(confirmKey("x", true)).toBeUndefined();
  expect(confirmKey("\x1b[A", true)).toBeUndefined();
});
