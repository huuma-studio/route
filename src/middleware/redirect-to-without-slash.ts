import type { RequestContext } from "../http/request.ts";
import type { Next } from "./middleware.ts";

export function redirectToWithoutSlash(
  ctx: RequestContext,
  next: Next,
): Promise<Response> | Response {
  const url = new URL(ctx.request.url);
  if (url.pathname.at(-1) === "/" && url.pathname !== "/") {
    // Strip repeated leading and trailing slashes so the relative Location
    // neither echoes an untrusted Host nor becomes protocol-relative (`//host`).
    const pathname =
      url.pathname.replace(/^\/+/, "/").replace(/\/+$/, "") || "/";
    return new Response(null, {
      status: 302,
      headers: { Location: `${pathname}${url.search}` },
    });
  }
  return next();
}
