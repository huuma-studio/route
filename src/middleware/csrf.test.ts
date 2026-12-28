import { describe, expect, it } from "vite-plus/test";
import { App } from "../app.ts";
import { csrf, type CsrfOptions } from "./csrf.ts";

function makeApp(options?: CsrfOptions) {
  const app = new App();
  app.use(csrf(options));
  app.get("/data", () => new Response("ok"));
  app.post("/mutate", () => new Response("mutated"));
  app.delete("/mutate", () => new Response("deleted"));
  return app.init();
}

describe("csrf", () => {
  it("allows safe methods even from cross-site origins", async () => {
    const handle = makeApp();
    const res = await handle(
      new Request("https://app.example/data", {
        method: "GET",
        headers: {
          "sec-fetch-site": "cross-site",
          origin: "https://evil.example",
        },
      }),
    );
    expect(res.status).toBe(200);
  });

  it("allows same-origin and direct (none) Fetch Metadata requests", async () => {
    const handle = makeApp();
    for (const site of ["same-origin", "none"]) {
      const res = await handle(
        new Request("https://app.example/mutate", {
          method: "POST",
          headers: { "sec-fetch-site": site },
        }),
      );
      expect(res.status, site).toBe(200);
    }
  });

  it("blocks cross-site and same-site state-changing requests with 403", async () => {
    const handle = makeApp();
    for (const site of ["cross-site", "same-site"]) {
      const res = await handle(
        new Request("https://app.example/mutate", {
          method: "POST",
          headers: {
            "sec-fetch-site": site,
            origin: "https://evil.example",
          },
        }),
      );
      expect(res.status, site).toBe(403);
    }
  });

  it("falls back to Origin when Sec-Fetch-Site is absent", async () => {
    const handle = makeApp();
    expect(
      (
        await handle(
          new Request("https://app.example/mutate", {
            method: "POST",
            headers: { origin: "https://app.example" },
          }),
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await handle(
          new Request("https://app.example/mutate", {
            method: "DELETE",
            headers: { origin: "https://evil.example" },
          }),
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await handle(
          new Request("https://app.example/mutate", {
            method: "POST",
            headers: { origin: "null" },
          }),
        )
      ).status,
    ).toBe(403);
  });

  it("allows configured trustedOrigins and respects requireOrigin", async () => {
    const handle = makeApp({
      trustedOrigins: ["https://partner.example"],
      requireOrigin: true,
    });

    expect(
      (
        await handle(
          new Request("https://app.example/mutate", {
            method: "POST",
            headers: {
              "sec-fetch-site": "cross-site",
              origin: "https://partner.example",
            },
          }),
        )
      ).status,
    ).toBe(200);

    // Missing both Sec-Fetch-Site and Origin is blocked when requireOrigin is true.
    expect(
      (
        await handle(
          new Request("https://app.example/mutate", { method: "POST" }),
        )
      ).status,
    ).toBe(403);

    // Allowed by default when requireOrigin is false (non-browser clients).
    const defaultHandle = makeApp();
    expect(
      (
        await defaultHandle(
          new Request("https://app.example/mutate", { method: "POST" }),
        )
      ).status,
    ).toBe(200);
  });

  it("rejects invalid trustedOrigins at setup time", () => {
    for (const invalid of [
      "*",
      "null",
      "https://partner.example/",
      "https://partner.example/path",
      "javascript:alert(1)",
    ]) {
      expect(() => csrf({ trustedOrigins: [invalid] }), invalid).toThrow(
        TypeError,
      );
    }
  });
});
