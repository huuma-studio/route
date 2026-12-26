import { HttpException } from "../http/exceptions/http-exception.ts";
import { InternalServerException } from "../http/exceptions/internal-server-exception.ts";
import { HttpMethod } from "../http/http-method.ts";
import type { RequestContext } from "../http/request.ts";
import type { Middleware, Next } from "./middleware.ts";

const VALID_METHODS = new Set<string>(Object.values(HttpMethod));

export interface CorsOptions {
  /** Origins allowed to read responses, such as `https://example.com`. `*` allows any origin. */
  allowedCorsDomains?: string[];
  /** Request headers allowed in preflights. Default: the requested headers. */
  allowedCorsHeaders?: string[];
  /** Methods allowed in preflights. Default: the requested method. */
  allowedCorsMethods?: HttpMethod[];
  /** Response headers the browser may expose to scripts. */
  exposedCorsHeaders?: string[];
  /** Allow cookies and HTTP authentication. Not allowed with `*`. Default: false. */
  allowCredentials?: boolean;
  /** Seconds a browser may cache a preflight response. */
  maxAge?: number;
}

/**
 * Answers CORS preflight requests and adds CORS headers to responses,
 * including error responses. Add it as app middleware, because preflight
 * `OPTIONS` requests don't match routes.
 *
 * @throws {TypeError} When `allowCredentials` is combined with `*` or `null`.
 */
export function Cors({
  allowedCorsDomains,
  allowedCorsHeaders,
  allowedCorsMethods,
  exposedCorsHeaders,
  allowCredentials,
  maxAge,
}: CorsOptions): Middleware {
  const hasWildcard = !!allowedCorsDomains?.includes("*");
  const hasNullOrigin = !!allowedCorsDomains?.some(
    (domain) => domain.toLowerCase() === "null",
  );
  // `*` and `null` (sent by sandboxed iframes on any website) must never be
  // combined with credentials, or any site could read authenticated responses.
  if (allowCredentials && (hasWildcard || hasNullOrigin)) {
    throw new TypeError(
      "Cors: `allowCredentials` can't be combined with the origin `*` or `null`, " +
        "because any website could then read responses with the user's " +
        "credentials. List the allowed origins instead.",
    );
  }

  const isAllowed = (origin: string) =>
    hasWildcard || !!allowedCorsDomains?.includes(origin);

  const corsHeaders = (origin: string | null): Headers => {
    // Wildcard responses are identical for all origins (including requests
    // without an `Origin` header), so emit literal `*` unconditionally so
    // shared caches can reuse the response for cross-origin requests without
    // fragmenting on `Vary: Origin`.
    if (hasWildcard) {
      const headers = new Headers({ "Access-Control-Allow-Origin": "*" });
      if (exposedCorsHeaders) {
        headers.set(
          "Access-Control-Expose-Headers",
          exposedCorsHeaders.join(", "),
        );
      }
      return headers;
    }

    // Responses differ by origin, so caches must not share them.
    const headers = new Headers({ Vary: "Origin" });
    if (!origin || !isAllowed(origin)) return headers;
    headers.set("Access-Control-Allow-Origin", origin);
    if (allowCredentials) {
      headers.set("Access-Control-Allow-Credentials", "true");
    }
    if (exposedCorsHeaders) {
      headers.set(
        "Access-Control-Expose-Headers",
        exposedCorsHeaders.join(", "),
      );
    }
    return headers;
  };

  return async (ctx: RequestContext, next: Next) => {
    const origin = ctx.request.headers.get("origin");
    const requestedMethod = ctx.request.headers.get(
      "access-control-request-method",
    );

    if (
      ctx.request.method === "OPTIONS" &&
      origin &&
      requestedMethod &&
      isAllowed(origin)
    ) {
      return preflight(
        corsHeaders(origin),
        requestedMethod,
        ctx.request.headers.get("access-control-request-headers"),
        allowedCorsMethods,
        allowedCorsHeaders,
        maxAge,
      );
    }

    const headers = corsHeaders(origin);
    let response: Response;
    try {
      response = await next();
    } catch (e) {
      // Let the browser read error responses too. The headers go on a copy,
      // because the thrown exception can be shared between requests.
      const exception =
        e instanceof HttpException
          ? copyException(e)
          : Object.assign(new InternalServerException(), { cause: e });
      appendHeaders(exception.headers, headers);
      throw exception;
    }
    return withHeaders(response, headers);
  };
}

function preflight(
  headers: Headers,
  requestedMethod: string,
  requestedHeaders: string | null,
  allowedMethods?: HttpMethod[],
  allowedHeaders?: string[],
  maxAge?: number,
): Response {
  headers.append("Vary", "Access-Control-Request-Method");
  headers.append("Vary", "Access-Control-Request-Headers");
  if (allowedMethods) {
    headers.set("Access-Control-Allow-Methods", allowedMethods.join(", "));
  } else {
    const normalizedMethod = requestedMethod.trim().toUpperCase();
    if (VALID_METHODS.has(normalizedMethod)) {
      headers.set("Access-Control-Allow-Methods", normalizedMethod);
    }
  }
  if (allowedHeaders) {
    headers.set("Access-Control-Allow-Headers", allowedHeaders.join(", "));
  } else if (requestedHeaders) {
    headers.set("Access-Control-Allow-Headers", requestedHeaders);
  }
  if (maxAge !== undefined) {
    headers.set("Access-Control-Max-Age", String(maxAge));
  }
  return new Response(null, { status: 204, headers });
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

function appendHeaders(target: Headers, headers: Headers): void {
  headers.forEach((value, name) => {
    if (name === "vary") target.append(name, value);
    else target.set(name, value);
  });
}

function withHeaders(response: Response, headers: Headers): Response {
  try {
    appendHeaders(response.headers, headers);
    return response;
  } catch {
    // Immutable headers, as on `Response.redirect()` or a `fetch()` response.
    const copy = new Response(response.body, response);
    appendHeaders(copy.headers, headers);
    return copy;
  }
}
