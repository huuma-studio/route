import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { App } from "../app.ts";
import { NotFoundException } from "../http/exceptions/not-found-exception.ts";
import { csrf } from "./csrf.ts";
import { securityHeaders } from "./security-headers.ts";

describe("securityHeaders", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sets default security headers and sends HSTS only over HTTPS", async () => {
    const app = new App();
    app.use(securityHeaders());
    app.get("/", () => new Response("ok"));
    const handle = app.init();

    const httpRes = await handle(new Request("http://example.com/"));
    expect(httpRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(httpRes.headers.get("x-frame-options")).toBe("DENY");
    expect(httpRes.headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(httpRes.headers.has("strict-transport-security")).toBe(false);

    const httpsRes = await handle(new Request("https://example.com/"));
    expect(httpsRes.headers.get("strict-transport-security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
  });

  it("preserves route-specific headers and handles immutable responses", async () => {
    const app = new App();
    app.use(
      securityHeaders({
        contentSecurityPolicy: "default-src 'self'",
        permissionsPolicy: "camera=()",
        crossOriginOpenerPolicy: "same-origin",
      }),
    );
    app.get(
      "/preview",
      () =>
        new Response("pdf", {
          headers: {
            "X-Frame-Options": "SAMEORIGIN",
            "Content-Security-Policy": "sandbox",
          },
        }),
    );
    app.get("/redirect", () => Response.redirect("https://example.com/next"));
    const handle = app.init();

    const preview = await handle(new Request("https://example.com/preview"));
    expect(preview.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(preview.headers.get("content-security-policy")).toBe("sandbox");
    expect(preview.headers.get("permissions-policy")).toBe("camera=()");
    expect(preview.headers.get("cross-origin-opener-policy")).toBe(
      "same-origin",
    );

    const redirect = await handle(new Request("https://example.com/redirect"));
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("x-content-type-options")).toBe("nosniff");
    expect(redirect.headers.get("x-frame-options")).toBe("DENY");
  });

  it("allows disabling individual headers", async () => {
    const app = new App();
    app.use(
      securityHeaders({
        xContentTypeOptions: false,
        xFrameOptions: false,
        referrerPolicy: false,
        strictTransportSecurity: false,
      }),
    );
    app.get("/", () => new Response("ok"));

    const res = await app.init()(new Request("https://example.com/"));
    expect(res.headers.has("x-content-type-options")).toBe(false);
    expect(res.headers.has("x-frame-options")).toBe(false);
    expect(res.headers.has("referrer-policy")).toBe(false);
    expect(res.headers.has("strict-transport-security")).toBe(false);
  });

  it("adds security headers to error responses without mutating shared exceptions", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const shared = new NotFoundException("Shared");
    const app = new App();
    app.use(securityHeaders({ contentSecurityPolicy: "default-src 'none'" }));
    app.use(csrf());
    app.get("/shared", () => {
      throw shared;
    });
    app.get("/boom", () => {
      throw new Error("boom");
    });
    app.post("/mutate", () => new Response("ok"));
    const handle = app.init();

    const notFound = await handle(new Request("https://example.com/missing"));
    expect(notFound.status).toBe(404);
    expect(notFound.headers.get("strict-transport-security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(notFound.headers.get("content-security-policy")).toBe(
      "default-src 'none'",
    );
    expect(notFound.headers.get("x-frame-options")).toBe("DENY");

    const sharedRes = await handle(new Request("https://example.com/shared"));
    expect(sharedRes.status).toBe(404);
    expect(sharedRes.headers.get("x-frame-options")).toBe("DENY");
    expect([...shared.headers]).toEqual([]);

    const csrfBlocked = await handle(
      new Request("https://example.com/mutate", {
        method: "POST",
        headers: {
          "sec-fetch-site": "cross-site",
          origin: "https://evil.example",
        },
      }),
    );
    expect(csrfBlocked.status).toBe(403);
    expect(csrfBlocked.headers.get("strict-transport-security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(csrfBlocked.headers.get("content-security-policy")).toBe(
      "default-src 'none'",
    );

    const serverErr = await handle(new Request("https://example.com/boom"));
    expect(serverErr.status).toBe(500);
    expect(serverErr.headers.get("strict-transport-security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(serverErr.headers.get("x-frame-options")).toBe("DENY");
  });

  it("leaves Response.error() untouched", async () => {
    const app = new App();
    app.use(securityHeaders());
    app.get("/net-err", () => Response.error());

    const res = await app.init()(new Request("https://example.com/net-err"));
    expect(res.type).toBe("error");
    expect(res.status).toBe(0);
  });
});
