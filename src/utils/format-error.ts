import { sanitizeLogValue } from "./logger.ts";

/**
 * Formats a thrown value for the log, with its stack. The stack repeats the
 * message, which can hold untrusted input, so newlines in it are escaped.
 * Lines that are still left, such as from a message that changed after the
 * stack was captured, are indented so none can pass as a log entry.
 */
export function formatError(e: unknown): string {
  if (!(e instanceof Error)) return sanitizeLogValue(String(e));
  const message = sanitizeLogValue(e.message);
  if (!e.stack) return message;
  // A replacer function, because `$&` in a replacement string is special.
  return e.stack
    .replace(e.message, () => message)
    .replace(/\n(?=\S)/g, "\n    ");
}
