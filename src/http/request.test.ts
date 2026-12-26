import { describe, expect, it } from "vite-plus/test";
import { BadRequestException } from "./exceptions/bad-request-exception.ts";
import { HttpMethod } from "./http-method.ts";
import { getSearchParams, getUrlParams, RequestContext } from "./request.ts";
import { Route } from "./route.ts";

describe("Request Helper:", () => {
  it("Search param: ref=https:huuma.io", () => {
    expect(
      getSearchParams(
        new Request("https://huuma.io?ref=https://huuma.io", {
          method: "GET",
        }),
      ),
    ).toEqual({
      ref: "https://huuma.io",
    });
  });

  it("URL params: decoded once", () => {
    const route = new Route({
      path: new URLPattern({ pathname: "/blog/:slug" }),
      method: HttpMethod.GET,
      handler: () => new Response(),
    });
    expect(
      getUrlParams(
        route,
        new Request("https://huuma.io/blog/caf%C3%A9%2050%25"),
      ),
    ).toEqual({ slug: "café 50%" });
    expect(() =>
      getUrlParams(route, new Request("https://huuma.io/blog/%E0%A4%A")),
    ).toThrow(BadRequestException);
  });

  it("RequestContext state has a null prototype and handles __proto__ safely", () => {
    const ctx = new RequestContext(new Request("https://huuma.io/"));
    ctx.set("key", "value");
    expect(ctx.get("toString")).toBeUndefined();
    expect(ctx.get("constructor")).toBeUndefined();

    ctx.set("__proto__", { polluted: true });
    expect(ctx.get("__proto__")).toEqual({ polluted: true });
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });
});
