import { NAME } from "../constants.ts";
import { isProd } from "./environment.ts";
import { envRevision, readEnv } from "./read-env.ts";

export const LogLevel = {
  TRACE: 10,
  DEBUG: 20,
  INFO: 30,
  WARN: 40,
  ERROR: 50,
  FATAL: 60,
} as const;
export type LogLevel = (typeof LogLevel)[keyof typeof LogLevel];

const ENV_VAR = "HUUMA_LOG_LEVEL";

const LEVEL_BY_NAME: Record<string, LogLevel> = {
  TRACE: LogLevel.TRACE,
  DEBUG: LogLevel.DEBUG,
  INFO: LogLevel.INFO,
  WARN: LogLevel.WARN,
  ERROR: LogLevel.ERROR,
  FATAL: LogLevel.FATAL,
};

// Verbose by default so local development shows everything; in production the
// output is limited to INFO and above unless the log level is set explicitly.
function resolveDefault(): LogLevel {
  return isProd() ? LogLevel.INFO : LogLevel.DEBUG;
}

function parseLevel(value: string | undefined): LogLevel | undefined {
  if (!value) return undefined;
  return LEVEL_BY_NAME[value.toUpperCase()];
}

function resolveLevel(): LogLevel {
  return parseLevel(readEnv(ENV_VAR)) ?? resolveDefault();
}

let explicitLevel: number | undefined;

// Resolved lazily instead of at import time, because platforms such as
// Cloudflare Workers only provide env per request (applied through `setEnv`).
let resolved: { level: LogLevel; revision: number } | undefined;

/**
 * Overrides the active log level at runtime. Takes precedence over
 * `HUUMA_LOG_LEVEL`. Any number works as a threshold, such as
 * `LogLevel.FATAL + 1` to silence everything.
 */
export function setLogLevel(level: number): void {
  explicitLevel = level;
}

export function getLogLevel(): number {
  if (explicitLevel !== undefined) return explicitLevel;
  const revision = envRevision();
  if (resolved?.revision !== revision) {
    resolved = { level: resolveLevel(), revision };
  }
  return resolved.level;
}

function shouldEmit(level: LogLevel): boolean {
  return level >= getLogLevel();
}

function emit(
  level: LogLevel,
  context: string,
  message: string,
  name = NAME,
): void {
  if (!shouldEmit(level)) return;

  const sink =
    level >= LogLevel.ERROR
      ? console.error
      : level >= LogLevel.WARN
        ? console.warn
        : level >= LogLevel.INFO
          ? console.info
          : console.log;
  // console.error and console.warn write to stderr, the others to stdout.
  const stream = level >= LogLevel.WARN ? "stderr" : "stdout";

  const now = date(new Date());
  const safeName = sanitizeLogValue(name);
  const safeContext = sanitizeLogValue(context);
  const safeMessage = sanitizeMessage(message);
  sink(
    useColor(stream)
      ? `${bold(now)} ${bold(colorize(safeName, level))} ${bold(safeContext)} ${safeMessage}`
      : `${now} ${safeName} ${safeContext} ${safeMessage}`,
  );
}

/**
 * Escapes control characters (including newlines, carriage returns, tabs and
 * ANSI escape sequences) in an untrusted value before interpolating it into a
 * log line, preventing log forging and terminal injection (CWE-117).
 */
export function sanitizeLogValue(value: string): string {
  return escapeControls(value, false);
}

function sanitizeMessage(value: string): string {
  return escapeControls(value, true);
}

function escapeControls(value: string, allowNewlineAndTab: boolean): string {
  let out = "";
  let last = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const isLineSep = code === 0x2028 || code === 0x2029;
    const isControl =
      code <= 0x1f || (code >= 0x7f && code <= 0x9f) || isLineSep;
    if (!isControl) continue;
    if (allowNewlineAndTab && (code === 0x0a || code === 0x09)) continue;
    out += value.slice(last, i);
    if (code === 0x0a) out += "\\n";
    else if (code === 0x0d) out += "\\r";
    else if (code === 0x09) out += "\\t";
    else if (isLineSep) out += `\\u${code.toString(16)}`;
    else out += `\\x${code.toString(16).padStart(2, "0")}`;
    last = i + 1;
  }
  return last === 0 ? value : out + value.slice(last);
}

type Streams = {
  process?: Record<"stdout" | "stderr", { isTTY?: boolean } | undefined>;
};

/**
 * Whether to color output to `stream`: `NO_COLOR` turns it off and
 * `FORCE_COLOR` on (https://no-color.org); otherwise only a terminal gets
 * colors, not log files, collectors or the Workers console.
 */
function useColor(stream: "stdout" | "stderr"): boolean {
  if (readEnv("NO_COLOR")) return false;
  const force = readEnv("FORCE_COLOR");
  if (force !== undefined) return force !== "0" && force !== "false";
  try {
    return (globalThis as Streams).process?.[stream]?.isTTY === true;
  } catch {
    return false;
  }
}

export function trace(context: string, message: string, name?: string) {
  emit(LogLevel.TRACE, context, message, name);
}

export function debug(context: string, message: string, name?: string) {
  emit(LogLevel.DEBUG, context, message, name);
}

export function info(context: string, message: string, name?: string) {
  emit(LogLevel.INFO, context, message, name);
}

export function warn(context: string, message: string, name?: string) {
  emit(LogLevel.WARN, context, message, name);
}

export function error(context: string, message: string, name?: string) {
  emit(LogLevel.ERROR, context, message, name);
}

export function fatal(context: string, message: string, name?: string) {
  emit(LogLevel.FATAL, context, message, name);
}

// Backward-compatible alias. Existing `log(...)` callers keep working and are
// treated as DEBUG output, which respects the configured log level.
export const log = debug;

function colorize(text: string, level: LogLevel): string {
  switch (level) {
    case LogLevel.TRACE:
    case LogLevel.DEBUG:
      return gray(text);
    case LogLevel.INFO:
      return green(text);
    case LogLevel.WARN:
      return yellow(text);
    case LogLevel.ERROR:
    case LogLevel.FATAL:
      return red(text);
    default:
      return text;
  }
}

function gray(text: string) {
  return `\x1b[90m${text}\x1b[0m`;
}

function red(text: string) {
  return `\x1b[31m${text}\x1b[0m`;
}

function yellow(text: string) {
  return `\x1b[33m${text}\x1b[0m`;
}

function green(text: string) {
  return `\x1b[32m${text}\x1b[0m`;
}

function bold(text: string) {
  return `\x1b[1m${text}\x1b[0m`;
}

function date(date: Date): string {
  return `${doubleDigits(date.getDate())}.${doubleDigits(
    date.getMonth() + 1,
  )}.${doubleDigits(date.getFullYear())} ${time(date)}`;
}

function time(date: Date): string {
  return `${doubleDigits(date.getHours())}:${doubleDigits(date.getMinutes())}:${doubleDigits(
    date.getSeconds(),
  )}`;
}

function doubleDigits(number: number): string {
  const str = number.toString();
  if (str.length === 1) {
    return `0${str}`;
  }
  return str;
}
