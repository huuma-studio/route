import { BadRequestException } from "../http/exceptions/bad-request-exception.ts";
import type { RequestContext } from "../http/request.ts";
import type { Middleware, Next } from "./middleware.ts";

// Reject characters that could inject a path, query, fragment, userinfo or whitespace.
const VALID_HOST = /^[^\s/?#@\\*]+$/;

type HostRule = {
  hostname: string;
  port: string;
  subdomains: boolean;
};

/**
 * Runtime-neutral middleware that rejects requests whose host is not in
 * `hosts` with `400 Bad Request`. Works on Deno, Bun, Node.js and Cloudflare
 * Workers.
 *
 * Entries are matched case-insensitively:
 * - `"example.com"` matches `example.com` on default ports (`80` for HTTP, `443` for HTTPS).
 * - `"example.com:8000"` or `"[::1]:8000"` matches that exact host and port.
 * - `".example.com"` matches `example.com` and any subdomain (`api.example.com`).
 *
 * @throws {TypeError} When an entry is empty, contains `*` or is not a valid host.
 */
export function allowedHosts(hosts: string[]): Middleware {
  const rules = hosts.map(parseRule);

  return (ctx: RequestContext, next: Next) => {
    const url = new URL(ctx.request.url);
    const hostHeader = ctx.request.headers.get("host");
    if (hostHeader !== null) {
      if (!VALID_HOST.test(hostHeader)) {
        throw new BadRequestException("Host not allowed");
      }
      let headerHost: string;
      try {
        const parsed = new URL(`${url.protocol}//${hostHeader}`);
        if (parsed.username || parsed.password || parsed.pathname !== "/") {
          throw new BadRequestException("Host not allowed");
        }
        headerHost = parsed.host;
      } catch (e) {
        if (e instanceof BadRequestException) throw e;
        throw new BadRequestException("Host not allowed");
      }
      if (headerHost !== url.host) {
        throw new BadRequestException("Host not allowed");
      }
    }

    const hostname = url.hostname.toLowerCase();
    const effectivePort = url.port || defaultPort(url.protocol);
    const matched = rules.some((rule) => {
      const portMatches =
        rule.port === "" ? url.port === "" : effectivePort === rule.port;
      if (!portMatches) return false;
      if (hostname === rule.hostname) return true;
      return rule.subdomains && hostname.endsWith(`.${rule.hostname}`);
    });

    if (!matched) {
      throw new BadRequestException("Host not allowed");
    }
    return next();
  };
}

function parseRule(entry: string): HostRule {
  if (!entry || !VALID_HOST.test(entry)) {
    throw new TypeError(`allowedHosts: invalid host entry "${entry}"`);
  }
  const subdomains = entry.startsWith(".");
  const raw = subdomains ? entry.slice(1) : entry;
  if (!raw || raw.startsWith(".") || raw.endsWith(".")) {
    throw new TypeError(`allowedHosts: invalid host entry "${entry}"`);
  }
  // Extract an explicit port before WHATWG URL normalization strips `:80`.
  const portMatch = /:(\d+)$/.exec(raw);
  const explicitPort = portMatch ? String(Number(portMatch[1])) : "";
  let parsed: URL;
  try {
    parsed = new URL(`http://${raw}`);
  } catch {
    throw new TypeError(`allowedHosts: invalid host entry "${entry}"`);
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash ||
    !parsed.hostname ||
    (subdomains &&
      (parsed.hostname.startsWith("[") ||
        /^\d+(\.\d+){3}$/.test(parsed.hostname)))
  ) {
    throw new TypeError(`allowedHosts: invalid host entry "${entry}"`);
  }
  return {
    hostname: parsed.hostname.toLowerCase(),
    port: explicitPort,
    subdomains,
  };
}

function defaultPort(protocol: string): string {
  if (protocol === "https:") return "443";
  if (protocol === "http:") return "80";
  return "";
}
