import assert from "node:assert/strict";
import {
  createServer as createHttpServer,
  request as httpRequest,
  Server as HttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  connect as connectHttp2,
  createServer as createHttp2Server,
} from "node:http2";
import {
  connect as connectNet,
  createServer as createNetServer,
} from "node:net";
import { App } from "../app.ts";
import { type NodeServer, serve, toRequest, writeResponse } from "./serve.ts";
import { afterEach, describe, it, vi } from "vite-plus/test";

let server: NodeServer | undefined;
const servers: { close(callback: () => void): void }[] = [];

afterEach(async () => {
  await server?.shutdown();
  server = undefined;
  await Promise.all(
    servers
      .splice(0)
      .map((s) => new Promise<void>((resolve) => s.close(resolve))),
  );
});

async function start(
  app: Parameters<typeof serve>[0],
  options?: Parameters<typeof serve>[1],
): Promise<string> {
  server = await serve(app, { port: 0, hostname: "127.0.0.1", ...options });
  return `http://127.0.0.1:${server.port}`;
}

// Sends a raw HTTP/1.1 request, so the path and Host header reach the server
// exactly as given (fetch would normalize them).
function rawGet(
  base: string,
  path: string,
  headers?: Record<string, string>,
  method = "GET",
): Promise<string> {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { hostname, port, path, headers, method },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve(body));
      },
    );
    req.once("error", reject);
    req.end();
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

// Sends a raw request and resolves with the status line of the response.
function statusLine(base: string, path = "/"): Promise<string> {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    const socket = connectNet(Number(port), hostname, () => {
      socket.write(
        `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`,
      );
    });
    let raw = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => (raw += chunk));
    socket.once("end", () => resolve(raw.split("\r\n")[0]));
    socket.once("error", reject);
  });
}

// A request as Node passes it, without a server: only what toRequest reads.
function nodeRequest(init: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  encrypted?: boolean;
}): IncomingMessage {
  const entries = Object.entries(init.headers ?? {});
  return {
    rawHeaders: entries.flat(),
    headers: Object.fromEntries(
      entries.map(([name, value]) => [name.toLowerCase(), value]),
    ),
    method: init.method ?? "GET",
    url: init.url,
    socket: { encrypted: init.encrypted ?? false },
  } as unknown as IncomingMessage;
}

// Serves `handle` with a plain node:http server, outside of serve().
async function listen(
  handle: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<string> {
  const http = createHttpServer(handle);
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  servers.push(http);
  return `http://127.0.0.1:${(http.address() as { port: number }).port}`;
}

const echoUrl = {
  fetch: (request: Request) => {
    const url = new URL(request.url);
    return new Response(`${url.host} ${url.pathname}`);
  },
};

describe("serve", () => {
  it("serves an app", async () => {
    const app = new App();
    app.get("/hello/:name", (ctx) => new Response(`Hello ${ctx.params?.name}`));
    const base = await start(app);

    const response = await fetch(`${base}/hello/node?x=1`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "Hello node");
  });

  it("passes the client address as the connection", async () => {
    const app = new App();
    app.get("/", (ctx) => Response.json(ctx.connection.remoteAddr));
    const base = await start(app);

    const remoteAddr = await (await fetch(base)).json();
    assert.equal(remoteAddr.transport, "tcp");
    assert.match(remoteAddr.hostname, /^(::ffff:)?127\.0\.0\.1$/);
    assert.equal(typeof remoteAddr.port, "number");
  });

  it("streams request bodies and keeps request headers", async () => {
    const app = new App();
    app.post(
      "/echo",
      async (ctx) =>
        new Response(await ctx.request.text(), {
          headers: { "X-Echo": ctx.request.headers.get("X-Custom") ?? "" },
        }),
    );
    const base = await start(app);

    const response = await fetch(`${base}/echo`, {
      method: "POST",
      headers: { "X-Custom": "value", "Content-Type": "text/plain" },
      body: "a".repeat(100_000),
    });
    assert.equal(response.headers.get("X-Echo"), "value");
    assert.equal((await response.text()).length, 100_000);
  });

  it("streams response bodies", async () => {
    const app = new App();
    app.get("/stream", () => {
      let i = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (i === 3) return controller.close();
          controller.enqueue(new TextEncoder().encode(`chunk${i++};`));
        },
      });
      return new Response(body, { headers: { "Content-Type": "text/plain" } });
    });
    const base = await start(app);

    const response = await fetch(`${base}/stream`);
    assert.equal(response.headers.get("Transfer-Encoding"), "chunked");
    assert.equal(await response.text(), "chunk0;chunk1;chunk2;");
  });

  it("sends multiple Set-Cookie headers", async () => {
    const app = new App();
    app.get("/cookies", () => {
      const headers = new Headers();
      headers.append("Set-Cookie", "a=1; Path=/");
      headers.append("Set-Cookie", "b=2; HttpOnly");
      return new Response(null, { status: 204, headers });
    });
    const base = await start(app);

    const response = await fetch(`${base}/cookies`);
    assert.equal(response.status, 204);
    assert.deepEqual(response.headers.getSetCookie(), [
      "a=1; Path=/",
      "b=2; HttpOnly",
    ]);
  });

  it("aborts the request signal and cancels the body when the client disconnects", async () => {
    const app = new App();
    let aborted!: Promise<void>;
    let cancelled!: Promise<void>;
    app.get("/slow", (ctx) => {
      aborted = new Promise((resolve) =>
        ctx.request.signal.addEventListener("abort", () => resolve()),
      );
      let markCancelled!: () => void;
      cancelled = new Promise((resolve) => (markCancelled = resolve));
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("first"));
        },
        cancel: () => markCancelled(),
      });
      return new Response(body);
    });
    const base = await start(app);

    await new Promise<void>((resolve, reject) => {
      const req = httpRequest(`${base}/slow`, (res) => {
        res.once("data", () => {
          req.destroy();
          resolve();
        });
      });
      req.once("error", (error) => {
        if ((error as NodeJS.ErrnoException).code !== "ECONNRESET") {
          reject(error);
        }
      });
      req.end();
    });

    // Both resolve only when the adapter reacts to the disconnect; otherwise
    // the test times out.
    await aborted;
    await cancelled;
  });

  it("cancels the body without logging when the client is gone before the response", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      let markCancelled!: () => void;
      const cancelled = new Promise<void>((resolve) => {
        markCancelled = resolve;
      });
      let client!: ReturnType<typeof httpRequest>;
      const base = await start({
        async fetch(request) {
          const aborted = new Promise((resolve) =>
            request.signal.addEventListener("abort", resolve),
          );
          client.destroy();
          await aborted;
          return new Response(new ReadableStream({ cancel: markCancelled }));
        },
      });
      client = httpRequest(base);
      client.on("error", () => {});
      client.end();

      // Resolves only when the adapter releases the body; otherwise the test
      // times out.
      await cancelled;
      await server?.shutdown();
      assert.equal(logged.mock.calls.length, 0);
    } finally {
      logged.mockRestore();
    }
  });

  it("keeps a path that starts with // instead of reading it as a host", async () => {
    const base = await start(echoUrl);
    const { host } = new URL(base);
    assert.equal(await rawGet(base, "//foo/bar"), `${host} //foo/bar`);
  });

  // Bun's HTTP server answers asterisk-form requests with 400 before any
  // JavaScript runs, so only real Node.js can pass this to the adapter.
  it.skipIf("Bun" in globalThis)(
    "routes OPTIONS * to the path /*",
    async () => {
      const app = new App();
      app.options(
        "/*",
        (ctx) => new Response(new URL(ctx.request.url).pathname),
      );
      const base = await start(app);
      assert.equal(await rawGet(base, "*", undefined, "OPTIONS"), "/*");
    },
  );

  it("takes the scheme from X-Forwarded-Proto only with trustProxy", async () => {
    const app = new App();
    app.get("/", (ctx) => new Response(new URL(ctx.request.url).protocol));
    const headers = { "X-Forwarded-Proto": "https" };

    const untrusted = await start(app);
    assert.equal(await rawGet(untrusted, "/", headers), "http:");
    await server?.shutdown();

    const trusted = await start(app, { trustProxy: true });
    assert.equal(await rawGet(trusted, "/", headers), "https:");
    assert.equal(await rawGet(trusted, "/"), "http:");
  });

  it("ignores a Host header that would change the path", async () => {
    const base = await start(echoUrl);
    assert.equal(
      await rawGet(base, "/page", { Host: "example.com/admin" }),
      "localhost /page",
    );
  });

  it("fails only the request when the handler returns Response.error()", async () => {
    let calls = 0;
    const base = await start({
      fetch: () => (calls++ === 0 ? Response.error() : new Response("ok")),
    });
    const consoleError = console.error;
    console.error = () => {};
    try {
      assert.equal((await fetch(base)).status, 500);
    } finally {
      console.error = consoleError;
    }
    assert.equal(await (await fetch(base)).text(), "ok");
  });

  it("returns 500 when the handler throws", async () => {
    const failing = {
      fetch: () => Promise.reject(new Error("handler failed")),
    };
    server = await serve(failing, { port: 0, hostname: "127.0.0.1" });
    const consoleError = console.error;
    console.error = () => {};
    try {
      const response = await fetch(`http://127.0.0.1:${server.port}/`);
      assert.equal(response.status, 500);
    } finally {
      console.error = consoleError;
    }
  });

  it("rejects without listening when the signal is already aborted", async () => {
    const port = await freePort();
    await assert.rejects(
      serve(new App(), { port, signal: AbortSignal.abort() }),
      { name: "AbortError" },
    );
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
  });

  it("closes the server when the signal aborts during startup", async () => {
    const port = await freePort();
    const controller = new AbortController();
    const starting = serve(new App(), {
      port,
      hostname: "127.0.0.1",
      signal: controller.signal,
    });
    controller.abort();
    await assert.rejects(starting, { name: "AbortError" });
    await assert.rejects(fetch(`http://127.0.0.1:${port}/`));
  });

  it("stops when the signal is aborted", async () => {
    const app = new App();
    app.get("/", () => new Response("ok"));
    const controller = new AbortController();
    const started = await serve(app, {
      port: 0,
      hostname: "127.0.0.1",
      signal: controller.signal,
    });
    const response = await fetch(`http://127.0.0.1:${started.port}/`);
    assert.equal(response.status, 200);
    await response.body?.cancel();

    controller.abort();
    await started.finished;
    await assert.rejects(fetch(`http://127.0.0.1:${started.port}/`));
  });
});

describe("serve request and response handling", () => {
  it("sends the standard reason phrase when the response has no status text", async () => {
    const base = await start({
      fetch: (request: Request) =>
        new URL(request.url).pathname === "/created"
          ? new Response(null, { status: 201, statusText: "Made" })
          : new Response("ok"),
    });
    assert.equal(await statusLine(base), "HTTP/1.1 200 OK");
    assert.equal(await statusLine(base, "/created"), "HTTP/1.1 201 Made");
  });

  it("answers 400 when Host is not in allowedHosts", async () => {
    const base = await start(echoUrl, { allowedHosts: ["app.example"] });
    const { hostname, port } = new URL(base);
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        { hostname, port, path: "/page", headers: { Host: "evil.example" } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.once("error", reject);
      req.end();
    });
    assert.equal(status, 400);
    assert.equal(
      await rawGet(base, "/page", { Host: "app.example" }),
      "app.example /page",
    );
  });

  it("keeps Node's default 60s headersTimeout when requestTimeout is 0", async () => {
    let captured:
      | { headersTimeout: number; requestTimeout: number }
      | undefined;
    const spy = vi.spyOn(HttpServer.prototype, "listen");
    spy.mockImplementation(function (this: HttpServer, ...args: unknown[]) {
      captured = this as unknown as {
        headersTimeout: number;
        requestTimeout: number;
      };
      spy.mockRestore();
      return (this.listen as (...a: unknown[]) => HttpServer)(...args);
    } as typeof HttpServer.prototype.listen);
    try {
      await start(echoUrl, { requestTimeout: 0 });
    } finally {
      spy.mockRestore();
    }
    assert.equal(captured?.requestTimeout, 0);
    assert.equal(captured?.headersTimeout, 60_000);
  });

  it("enforces short headersTimeout promptly without waiting for Node's 30s sweep", async () => {
    const base = await start(echoUrl, { headersTimeout: 150 });
    const { hostname, port } = new URL(base);
    const startedAt = Date.now();
    const raw = await new Promise<string>((resolve, reject) => {
      const socket = connectNet(Number(port), hostname, () => {
        // Send incomplete headers so Node waits for the rest until headersTimeout.
        socket.write("GET / HTTP/1.1\r\nHost: x\r\n");
      });
      let data = "";
      socket.setEncoding("utf8");
      socket.on("data", (chunk) => (data += chunk));
      socket.once("close", () => resolve(data));
      socket.once("error", (err) => {
        if ((err as NodeJS.ErrnoException).code === "ECONNRESET") resolve(data);
        else reject(err);
      });
    });
    assert.ok(Date.now() - startedAt < 2_000);
    assert.match(raw, /^HTTP\/1\.1 408 /);
  });

  it("rejects invalid timeout or header size options", async () => {
    await assert.rejects(
      serve(new App(), { port: 0, hostname: "127.0.0.1", headersTimeout: -1 }),
      RangeError,
    );
    await assert.rejects(
      serve(new App(), { port: 0, hostname: "127.0.0.1", maxHeaderSize: 0 }),
      RangeError,
    );
    await assert.rejects(
      serve(new App(), {
        port: 0,
        hostname: "127.0.0.1",
        connectionsCheckingInterval: 0,
      }),
      RangeError,
    );
  });

  it("answers a malformed request target with 400", async () => {
    const base = await start(echoUrl);
    assert.match(await statusLine(base, "foo"), /^HTTP\/1\.1 400 /);
  });

  it("logs a body that fails while streaming and ends the response", async () => {
    const base = await start({
      fetch: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("partial"));
              setTimeout(
                () => controller.error(new Error("render failed")),
                20,
              );
            },
          }),
        ),
    });
    const logged: unknown[] = [];
    const consoleError = console.error;
    console.error = (...args: unknown[]) => logged.push(...args);
    try {
      await assert.rejects((await fetch(base)).text());
      await new Promise((resolve) => setTimeout(resolve, 20));
    } finally {
      console.error = consoleError;
    }
    assert.match(String(logged.join(" ")), /render failed/);
  });
});

describe("toRequest", () => {
  const signal = new AbortController().signal;

  it("keeps the scheme of HTTPS requests", () => {
    const headers = { Host: "localhost:5173" };
    assert.equal(
      toRequest(
        nodeRequest({ url: "/de/about", headers, encrypted: true }),
        signal,
      ).url,
      "https://localhost:5173/de/about",
    );
    assert.equal(
      toRequest(nodeRequest({ url: "/de/about", headers }), signal).url,
      "http://localhost:5173/de/about",
    );
  });

  it("takes the scheme from X-Forwarded-Proto with trustProxy", () => {
    const url = (
      proto: string,
      trustProxy: boolean | number = true,
      encrypted = false,
    ) =>
      toRequest(
        nodeRequest({
          url: "/a",
          headers: { Host: "example.com", "X-Forwarded-Proto": proto },
          encrypted,
        }),
        signal,
        { trustProxy },
      ).url;
    assert.equal(url("https"), "https://example.com/a");
    assert.equal(url("HTTPS, http"), "https://example.com/a");
    assert.equal(url("http", true, true), "http://example.com/a");
    // Hop count reads from the right, ignoring client-prepended values.
    assert.equal(url("https, http", 1), "http://example.com/a");
    assert.equal(url("http, https", 1), "https://example.com/a");
    assert.equal(url("http, https, http", 2), "https://example.com/a");
    assert.equal(url("https", 0), "http://example.com/a");
    // Blank entries do not shift hop positions, and too few entries fall back
    // to the socket rather than clamping onto an untrusted entry.
    assert.equal(url(", https", true), "http://example.com/a");
    assert.equal(url("https, ", 1), "http://example.com/a");
    assert.equal(url("https", 2), "http://example.com/a");
    // Unknown values and untrusted headers fall back to the socket.
    assert.equal(url("javascript"), "http://example.com/a");
    assert.equal(url("https", false), "http://example.com/a");
    assert.throws(
      () => toRequest(nodeRequest({ url: "/a" }), signal, { trustProxy: -1 }),
      RangeError,
    );
  });

  it("rejects mismatched :authority and Host headers", () => {
    assert.throws(
      () =>
        toRequest(
          nodeRequest({
            url: "/a",
            headers: {
              ":authority": "example.com",
              host: "attacker.example",
            },
          }),
          signal,
        ),
      TypeError,
    );
    // Case-insensitive match is accepted.
    assert.equal(
      toRequest(
        nodeRequest({
          url: "/a",
          headers: { ":authority": "Example.COM", host: "example.com" },
        }),
        signal,
      ).url,
      "http://example.com/a",
    );
  });

  it("enforces allowedHosts when configured", () => {
    const allowedHosts = ["example.com", "api.example.com:8443"];
    assert.equal(
      toRequest(
        nodeRequest({ url: "/a", headers: { Host: "EXAMPLE.COM" } }),
        signal,
        { allowedHosts },
      ).url,
      "http://example.com/a",
    );
    assert.throws(
      () =>
        toRequest(
          nodeRequest({ url: "/a", headers: { Host: "evil.example" } }),
          signal,
          { allowedHosts },
        ),
      TypeError,
    );
    assert.throws(
      () => toRequest(nodeRequest({ url: "/a" }), signal, { allowedHosts }),
      TypeError,
    );
  });

  it("takes the host from HTTP/2's :authority and skips pseudo-headers", () => {
    const request = toRequest(
      nodeRequest({
        url: "/de/about",
        headers: {
          ":authority": "localhost:5173",
          ":path": "/de/about",
          accept: "text/html",
        },
        encrypted: true,
      }),
      signal,
    );
    assert.equal(request.url, "https://localhost:5173/de/about");
    assert.deepEqual([...request.headers], [["accept", "text/html"]]);
  });

  it("falls back to localhost for a host that would change the path", () => {
    const request = toRequest(
      nodeRequest({
        url: "/page",
        headers: { ":authority": "example.com/admin" },
      }),
      signal,
    );
    assert.equal(request.url, "http://localhost/page");
  });

  it("maps the targets *, absolute-form and //", () => {
    const headers = { Host: "example.com" };
    const url = (target: string) =>
      toRequest(nodeRequest({ url: target, headers }), signal).url;
    assert.equal(url("*"), "http://example.com/*");
    // Absolute-form targets keep only path and query; scheme and host stay
    // bound to the connection and validated Host header.
    assert.equal(
      url("https://other.example/a?b=1"),
      "http://example.com/a?b=1",
    );
    assert.equal(url("//foo/bar"), "http://example.com//foo/bar");
  });

  it("rejects credentials in an absolute-form target", () => {
    assert.throws(
      () =>
        toRequest(
          nodeRequest({
            url: "http://user:pass@example.com/a",
            headers: { Host: "example.com" },
          }),
          signal,
        ),
      TypeError,
    );
  });

  it("throws a TypeError for a malformed target", () => {
    for (const target of ["foo", "mailto:a@example.com", ""]) {
      assert.throws(
        () => toRequest(nodeRequest({ url: target }), signal),
        TypeError,
      );
    }
  });
});

describe("writeResponse", () => {
  it("throws on a network error response before writing anything", async () => {
    const base = await listen((_req, res) => {
      writeResponse(Response.error(), res).catch((error: unknown) => {
        res.end(`${error instanceof TypeError} ${res.headersSent}`);
      });
    });
    assert.equal(await (await fetch(base)).text(), "true false");
  });

  describe("while streaming the body", () => {
    // Serves `body` and resolves with how writeResponse ended.
    async function serveBody(body: () => ReadableStream<Uint8Array>) {
      let settled!: Promise<string>;
      const base = await listen((_req, res) => {
        settled = writeResponse(new Response(body()), res).then(
          () => "resolved",
          (error: Error) => error.message,
        );
      });
      return { base, outcome: () => settled };
    }
    const chunk = new TextEncoder().encode("partial");

    it("rejects with the error of a failing body", async () => {
      const { base, outcome } = await serveBody(
        () =>
          new ReadableStream({
            start(controller) {
              controller.enqueue(chunk);
              setTimeout(
                () => controller.error(new Error("render failed")),
                20,
              );
            },
          }),
      );
      // The client gets a truncated response once the caller destroys it;
      // here nobody does, so only the outcome is checked.
      const response = await fetch(base);
      await response.body?.getReader().read();
      assert.equal(await outcome(), "render failed");
    });

    it("doesn't reject when the client goes away", async () => {
      const { base, outcome } = await serveBody(
        () =>
          new ReadableStream({
            pull: (controller) =>
              new Promise((resolve) => setTimeout(resolve, 10)).then(() => {
                controller.enqueue(chunk);
              }),
          }),
      );
      const client = new AbortController();
      const response = await fetch(base, { signal: client.signal });
      await response.body?.getReader().read();
      client.abort();
      assert.equal(await outcome(), "resolved");
    });
  });
});

describe("HTTP/2", () => {
  it("streams request bodies", async () => {
    const http2 = createHttp2Server(async (req, res) => {
      const request = toRequest(req, new AbortController().signal);
      const body = await request.text();
      await writeResponse(
        new Response(`${request.method} ${body.length} ${body.slice(-3)}`),
        res,
      );
    });
    await new Promise<void>((resolve) => http2.listen(0, "127.0.0.1", resolve));
    servers.push(http2);
    const { port } = http2.address() as { port: number };

    const client = connectHttp2(`http://127.0.0.1:${port}`);
    try {
      const body = await new Promise<string>((resolve, reject) => {
        const stream = client.request({
          ":method": "POST",
          ":path": "/upload",
        });
        let text = "";
        stream.setEncoding("utf8");
        stream.on("data", (data: string) => (text += data));
        stream.once("end", () => resolve(text));
        stream.once("error", reject);
        // Several frames, so the body arrives in chunks.
        stream.write("a".repeat(100_000));
        stream.end("end");
      });
      assert.equal(body, "POST 100003 end");
    } finally {
      client.close();
    }
  });

  it("cancels the body when the client is gone before the response", async () => {
    let markCancelled!: () => void;
    const cancelled = new Promise<void>((resolve) => {
      markCancelled = resolve;
    });
    let settled!: Promise<string>;
    const http2 = createHttp2Server((_req, res) => {
      res.once("close", () => {
        const body = new ReadableStream({ cancel: markCancelled });
        settled = writeResponse(new Response(body), res).then(
          () => "resolved",
          (error: Error) => error.message,
        );
      });
      client.destroy();
    });
    await new Promise<void>((resolve) => http2.listen(0, "127.0.0.1", resolve));
    servers.push(http2);
    const { port } = http2.address() as { port: number };
    const client = connectHttp2(`http://127.0.0.1:${port}`);
    client.on("error", () => {});
    client.request({ ":path": "/" }).on("error", () => {});
    await cancelled;
    assert.equal(await settled, "resolved");
  });

  for (const how of ["closes its stream", "drops the connection"]) {
    it(`doesn't reject when the client ${how} while the body streams`, async () => {
      let settled!: Promise<string>;
      const http2 = createHttp2Server((_req, res) => {
        const chunk = new TextEncoder().encode("partial");
        const body = new ReadableStream({
          pull: (controller) =>
            new Promise((resolve) => setTimeout(resolve, 10)).then(() => {
              controller.enqueue(chunk);
            }),
        });
        settled = writeResponse(new Response(body), res).then(
          () => "resolved",
          (error: Error) => error.message,
        );
      });
      await new Promise<void>((resolve) =>
        http2.listen(0, "127.0.0.1", resolve),
      );
      servers.push(http2);
      const { port } = http2.address() as { port: number };

      const client = connectHttp2(`http://127.0.0.1:${port}`);
      client.on("error", () => {});
      try {
        const stream = client.request({ ":path": "/" });
        stream.on("error", () => {});
        await new Promise((resolve) => stream.once("data", resolve));
        if (how === "closes its stream") stream.close();
        else client.destroy();
        assert.equal(await settled, "resolved");
      } finally {
        client.destroy();
      }
    });
  }

  it("converts requests and responses without warnings", async () => {
    const warnings: string[] = [];
    const onWarning = (warning: Error) => warnings.push(warning.message);
    process.on("warning", onWarning);

    const http2 = createHttp2Server((req, res) => {
      const request = toRequest(req, new AbortController().signal);
      const headers = new Headers({
        connection: "keep-alive",
        "x-url": request.url,
      });
      headers.append("set-cookie", "a=1");
      headers.append("set-cookie", "b=2");
      void writeResponse(
        new Response("h2", { status: 201, statusText: "Created", headers }),
        res,
      );
    });
    await new Promise<void>((resolve) => http2.listen(0, "127.0.0.1", resolve));
    servers.push(http2);
    const { port } = http2.address() as { port: number };

    const client = connectHttp2(`http://localhost:${port}`);
    try {
      const { headers, body } = await new Promise<{
        headers: Record<string, unknown>;
        body: string;
      }>((resolve, reject) => {
        const stream = client.request({ ":path": "/de/about?x=1" });
        let headers: Record<string, unknown> = {};
        let body = "";
        stream.setEncoding("utf8");
        stream.once("response", (h) => (headers = h));
        stream.on("data", (data: string) => (body += data));
        stream.once("end", () => resolve({ headers, body }));
        stream.once("error", reject);
      });
      // Warnings are emitted on the next tick.
      await new Promise((resolve) => setTimeout(resolve, 10));

      assert.equal(headers[":status"], 201);
      assert.equal(headers["x-url"], `http://localhost:${port}/de/about?x=1`);
      assert.equal(headers.connection, undefined);
      assert.deepEqual(headers["set-cookie"], ["a=1", "b=2"]);
      assert.equal(body, "h2");
      assert.deepEqual(warnings, []);
    } finally {
      client.close();
      process.off("warning", onWarning);
    }
  });
});
