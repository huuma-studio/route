import { describe, expect, it } from "vite-plus/test";
import { App } from "../app.ts";
import { allowedHosts } from "./allowed-hosts.ts";

function makeApp(hosts: string[]) {
  const app = new App();
  app.use(allowedHosts(hosts));
  app.get("/", () => new Response("ok"));
  return app.init();
}

describe("allowedHosts", () => {
  it("allows listed hosts case-insensitively and rejects others with 400", async () => {
    const handle = makeApp(["Example.COM", "api.example.com:8443"]);

    expect((await handle(new Request("https://example.com/"))).status).toBe(
      200,
    );
    expect((await handle(new Request("https://EXAMPLE.COM:443/"))).status).toBe(
      200,
    );
    expect(
      (await handle(new Request("https://api.example.com:8443/"))).status,
    ).toBe(200);

    // Unlisted host or port is rejected.
    expect((await handle(new Request("https://evil.example/"))).status).toBe(
      400,
    );
    expect((await handle(new Request("http://example.com:8000/"))).status).toBe(
      400,
    );
    expect((await handle(new Request("https://api.example.com/"))).status).toBe(
      400,
    );
  });

  it("matches default ports explicitly when configured with :80 or :443", async () => {
    const handle = makeApp(["example.com:443", "plain.example:80"]);

    expect((await handle(new Request("https://example.com/"))).status).toBe(
      200,
    );
    expect((await handle(new Request("http://example.com/"))).status).toBe(400);
    expect((await handle(new Request("http://plain.example/"))).status).toBe(
      200,
    );
    expect((await handle(new Request("https://plain.example/"))).status).toBe(
      400,
    );
  });

  it("supports leading-dot subdomain matching without partial-label bypass", async () => {
    const handle = makeApp([".example.com"]);

    expect((await handle(new Request("https://example.com/"))).status).toBe(
      200,
    );
    expect((await handle(new Request("https://sub.example.com/"))).status).toBe(
      200,
    );
    expect((await handle(new Request("https://a.b.example.com/"))).status).toBe(
      200,
    );
    expect(
      (await handle(new Request("https://evil-example.com/"))).status,
    ).toBe(400);
  });

  it("supports IPv6 literal hosts", async () => {
    const handle = makeApp(["[::1]:8000"]);
    expect((await handle(new Request("http://[::1]:8000/"))).status).toBe(200);
    expect((await handle(new Request("http://[::1]:9000/"))).status).toBe(400);
  });

  it("rejects requests whose Host header disagrees with request.url", async () => {
    const handle = makeApp(["example.com"]);
    const mismatched = new Request("https://example.com/", {
      headers: { Host: "evil.example" },
    });
    expect((await handle(mismatched)).status).toBe(400);

    const matching = new Request("https://example.com/", {
      headers: { Host: "EXAMPLE.COM:443" },
    });
    expect((await handle(matching)).status).toBe(200);
  });

  it("fails closed when the allowlist is empty", async () => {
    const handle = makeApp([]);
    expect((await handle(new Request("https://example.com/"))).status).toBe(
      400,
    );
  });

  it("rejects invalid host patterns at setup time", () => {
    for (const invalid of [
      "",
      "*",
      "*.example.com",
      "https://example.com",
      "example.com/path",
      "user@example.com",
      ".",
      "..example.com",
      "example.com.",
    ]) {
      expect(() => allowedHosts([invalid]), invalid).toThrow(TypeError);
    }
  });
});
