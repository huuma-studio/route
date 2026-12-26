import { describe, expect, it } from "vite-plus/test";
import { formatError } from "./format-error.ts";

describe("formatError", () => {
  it("keeps the stack frames on their own lines", () => {
    expect(formatError(new Error("broken"))).toMatch(
      /^Error: broken\n\s+at .*format-error\.test\.ts/,
    );
  });

  it("escapes newlines in the message", () => {
    const text = formatError(new Error("a\nFORGED $& line"));
    expect(text).toContain("Error: a\\nFORGED $& line\n");
  });

  it("indents lines of a message that changed after the stack was captured", () => {
    const error = new Error("a\nFORGED");
    void error.stack;
    error.message = "changed";
    expect(formatError(error)).toContain("Error: a\n    FORGED\n");
  });

  it("indents lines from the error's name", () => {
    const error = new Error("a");
    error.stack = "Custom\nFORGED: a\n    at file.ts:1:1";
    expect(formatError(error)).toBe(
      "Custom\n    FORGED: a\n    at file.ts:1:1",
    );
  });

  it("falls back to the message without a stack", () => {
    const error = new Error("a\nb");
    error.stack = undefined;
    expect(formatError(error)).toBe("a\\nb");
  });

  it("escapes thrown values that aren't errors", () => {
    expect(formatError("a\nb")).toBe("a\\nb");
  });
});
