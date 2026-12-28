import { HttpException } from "../http/exceptions/http-exception.ts";
import { HttpStatus } from "../http/http-status.ts";
import type { RequestContext } from "../http/request.ts";
import type { Middleware, Next } from "./middleware.ts";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export interface CsrfOptions {
  /**
   * Additional origins allowed to send cross-origin state-changing requests,
   * such as `["https://admin.example.com"]`.
   */
  trustedOrigins?: string[];
  /**
   * Reject state-changing requests that carry neither `Sec-Fetch-Site` nor
   * `Origin` (for example non-browser clients). Default: `false`.
   */
  requireOrigin?: boolean;
}

/**
 * Stateless CSRF protection for browser requests using Fetch Metadata
 * (`Sec-Fetch-Site`) with an `Origin` fallback.
 *
 * Safe methods (`GET`, `HEAD`, `OPTIONS`) pass through. Cross-site
 * state-changing requests are rejected with `403 Forbidden` unless their
 * `Origin` is in `trustedOrigins`.
 *
 * @throws {TypeError} When an entry in `trustedOrigins` is not a valid `http:` or `https:` origin.
 */
export function csrf(options?: CsrfOptions): Middleware {
  const trusted = new Set(
    (options?.trustedOrigins ?? []).map(parseTrustedOrigin),
  );
  const requireOrigin = options?.requireOrigin ?? false;

  return (ctx: RequestContext, next: Next) => {
    if (SAFE_METHODS.has(ctx.request.method.toUpperCase())) {
      return next();
    }

    const origin = ctx.request.headers.get("origin");
    const secFetchSite = ctx.request.headers
      .get("sec-fetch-site")
      ?.trim()
      .toLowerCase();

    if (secFetchSite !== undefined) {
      if (secFetchSite === "same-origin" || secFetchSite === "none") {
        return next();
      }
      if (origin && trusted.has(origin)) {
        return next();
      }
      throw new HttpException(
        "Cross-site request blocked",
        HttpStatus.FORBIDDEN,
      );
    }

    if (origin !== null) {
      const requestOrigin = new URL(ctx.request.url).origin;
      if (origin === requestOrigin || trusted.has(origin)) {
        return next();
      }
      throw new HttpException(
        "Cross-site request blocked",
        HttpStatus.FORBIDDEN,
      );
    }

    if (requireOrigin) {
      throw new HttpException(
        "Cross-site request blocked",
        HttpStatus.FORBIDDEN,
      );
    }
    return next();
  };
}

function parseTrustedOrigin(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new TypeError(`csrf: invalid trusted origin "${value}"`);
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.origin !== value.toLowerCase()
  ) {
    throw new TypeError(
      `csrf: trusted origin must be an http(s) origin without path or trailing slash: "${value}"`,
    );
  }
  return parsed.origin;
}
