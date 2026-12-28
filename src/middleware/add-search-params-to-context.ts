import {
  getSearchParams,
  type RequestContext,
  type SearchParams,
} from "../http/request.ts";
import type { Next } from "./middleware.ts";

export function addSearchParamsToContext(
  ctx: RequestContext,
  next: Next,
): Promise<Response> {
  // Parse query parameters lazily on first read so routes that don't use
  // `ctx.search` (and 404 requests) pay no parsing or allocation cost.
  let parsed: SearchParams | undefined;
  let initialized = false;
  Object.defineProperty(ctx, "search", {
    configurable: true,
    enumerable: true,
    get(): SearchParams | undefined {
      if (!initialized) {
        initialized = true;
        parsed = getSearchParams(ctx.request);
      }
      return parsed;
    },
    set(value: SearchParams | undefined) {
      initialized = true;
      parsed = value;
    },
  });
  return next();
}
