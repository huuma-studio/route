import { HttpException } from "../http/exceptions/http-exception.ts";
import { InternalServerException } from "../http/exceptions/internal-server-exception.ts";
import type { RequestContext } from "../http/request.ts";
import type { Middleware, Next } from "./middleware.ts";

export interface SecurityHeadersOptions {
  /** `X-Content-Type-Options` value, or `false` to omit. Default: `"nosniff"`. */
  xContentTypeOptions?: string | false;
  /** `X-Frame-Options` value, or `false` to omit. Default: `"DENY"`. */
  xFrameOptions?: string | false;
  /** `Referrer-Policy` value, or `false` to omit. Default: `"strict-origin-when-cross-origin"`. */
  referrerPolicy?: string | false;
  /**
   * `Strict-Transport-Security` value sent on `https:` requests.
   * `true` sends `"max-age=31536000; includeSubDomains"`; `false` disables it.
   * Default: `true`.
   */
  strictTransportSecurity?: string | boolean;
  /** Optional `Content-Security-Policy` header value. Default: `false` (omitted). */
  contentSecurityPolicy?: string | false;
  /** Optional `Permissions-Policy` header value. Default: `false` (omitted). */
  permissionsPolicy?: string | false;
  /** Optional `Cross-Origin-Opener-Policy` header value. Default: `false` (omitted). */
  crossOriginOpenerPolicy?: string | false;
}

const DEFAULT_HSTS = "max-age=31536000; includeSubDomains";

/**
 * Adds baseline browser security headers to responses (including error
 * responses) without overwriting headers already set by a route or downstream
 * middleware. Leaves `101` WebSocket upgrades and network error responses
 * (`Response.error()`) untouched.
 */
export function securityHeaders(options?: SecurityHeadersOptions): Middleware {
  const xContentTypeOptions = options?.xContentTypeOptions ?? "nosniff";
  const xFrameOptions = options?.xFrameOptions ?? "DENY";
  const referrerPolicy =
    options?.referrerPolicy ?? "strict-origin-when-cross-origin";
  const hsts =
    options?.strictTransportSecurity === false
      ? false
      : typeof options?.strictTransportSecurity === "string"
        ? options.strictTransportSecurity
        : DEFAULT_HSTS;
  const csp = options?.contentSecurityPolicy ?? false;
  const permissionsPolicy = options?.permissionsPolicy ?? false;
  const coop = options?.crossOriginOpenerPolicy ?? false;

  return async (ctx: RequestContext, next: Next) => {
    const toSet: [string, string][] = [];
    if (xContentTypeOptions) {
      toSet.push(["X-Content-Type-Options", xContentTypeOptions]);
    }
    if (xFrameOptions) {
      toSet.push(["X-Frame-Options", xFrameOptions]);
    }
    if (referrerPolicy) {
      toSet.push(["Referrer-Policy", referrerPolicy]);
    }
    if (hsts && new URL(ctx.request.url).protocol === "https:") {
      toSet.push(["Strict-Transport-Security", hsts]);
    }
    if (csp) {
      toSet.push(["Content-Security-Policy", csp]);
    }
    if (permissionsPolicy) {
      toSet.push(["Permissions-Policy", permissionsPolicy]);
    }
    if (coop) {
      toSet.push(["Cross-Origin-Opener-Policy", coop]);
    }

    let response: Response;
    try {
      response = await next();
    } catch (e) {
      if (!toSet.length) throw e;
      const exception =
        e instanceof HttpException
          ? copyException(e)
          : Object.assign(new InternalServerException(), { cause: e });
      for (const [name, value] of toSet) {
        if (!exception.headers.has(name)) {
          exception.headers.set(name, value);
        }
      }
      throw exception;
    }

    if (response.status === 101 || response.type === "error" || !toSet.length) {
      return response;
    }
    return applyMissingHeaders(response, toSet);
  };
}

// A copy with its own headers that keeps the class, message, stack and cause.
function copyException(exception: HttpException): HttpException {
  const copy = Object.create(
    Object.getPrototypeOf(exception) as object,
    Object.getOwnPropertyDescriptors(exception),
  ) as HttpException;
  // V8's `stack` accessor only works on the original error.
  Object.defineProperty(copy, "stack", {
    value: exception.stack,
    writable: true,
    configurable: true,
  });
  copy.headers = new Headers(exception.headers);
  return copy;
}

function applyMissingHeaders(
  response: Response,
  entries: [string, string][],
): Response {
  try {
    for (const [name, value] of entries) {
      if (!response.headers.has(name)) {
        response.headers.set(name, value);
      }
    }
    return response;
  } catch {
    // Immutable headers (for example `Response.redirect()`).
    const copy = new Response(response.body, response);
    for (const [name, value] of entries) {
      if (!copy.headers.has(name)) {
        copy.headers.set(name, value);
      }
    }
    return copy;
  }
}
