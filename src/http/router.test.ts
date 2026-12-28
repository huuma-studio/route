import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { App, type AppContext } from "../app.ts";
import { NotFoundException } from "./exceptions/not-found-exception.ts";
import type { Route } from "./route.ts";

function app() {
  const app = new App();
  app.get("/users", () => new Response("users", { headers: { "X-A": "1" } }));
  app.post("/users", () => new Response("created", { status: 201 }));
  app.get("/users/:id", (ctx) => Response.json(ctx.params));
  app.head("/explicit", () => new Response(null, { headers: { "X-B": "2" } }));
  app.get("/explicit", () => new Response("get"));
  app.head("/explicit-body", () => new Response("not allowed"));
  app.get("/missing", () => {
    throw new NotFoundException("missing");
  });
  app.post("/only-post", () => new Response("created", { status: 201 }));
  return app.init();
}

const request = (path: string, method = "GET") =>
  new Request(`http://localhost${path}`, { method });

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("Router", () => {
  it("matches routes by method and path", async () => {
    const handle = app();
    expect(await (await handle(request("/users"))).text()).toBe("users");
    expect((await handle(request("/users", "POST"))).status).toBe(201);
  });

  it("passes the path parameters", async () => {
    const response = await app()(request("/users/42?x=1"));
    expect(await response.json()).toEqual({ id: "42" });
  });

  it("answers an unknown path with 404", async () => {
    expect((await app()(request("/nope"))).status).toBe(404);
  });

  describe("exact paths", () => {
    it("keeps registration order between patterns and exact paths", async () => {
      const app = new App();
      app.get("/a/:id", () => new Response("pattern"));
      app.get("/a/me", () => new Response("exact"));
      app.get("/b/me", () => new Response("exact"));
      app.get("/b/:id", () => new Response("pattern"));
      const handle = app.init();

      expect(await (await handle(request("/a/me"))).text()).toBe("pattern");
      expect(await (await handle(request("/b/me"))).text()).toBe("exact");
      expect(await (await handle(request("/b/1"))).text()).toBe("pattern");
    });

    it("matches escaped and encoded paths", async () => {
      const app = new App();
      app.get("/a\\:b", () => new Response("colon"));
      app.get("/a b/ä", () => new Response("encoded"));
      const handle = app.init();

      expect(await (await handle(request("/a:b"))).text()).toBe("colon");
      expect(await (await handle(request("/a%20b/%C3%A4"))).text()).toBe(
        "encoded",
      );
    });

    it("finds routes added or grouped after the first request", async () => {
      const app = new App();
      app.get("/", () => new Response("root"));
      expect((await app.fetch(request("/"))).status).toBe(200);

      const route = app.get("/late", () => new Response("late"));
      expect(await (await app.fetch(request("/late"))).text()).toBe("late");

      app.group("/api", [route]);
      expect((await app.fetch(request("/late"))).status).toBe(404);
      expect(await (await app.fetch(request("/api/late"))).text()).toBe("late");
    });

    it("lists the allowed methods in registration order", async () => {
      const app = new App();
      app.get("/users/:id", () => new Response());
      app.put("/users/me", () => new Response());
      app.delete("/users/:id", () => new Response());
      const response = await app.init()(request("/users/me", "POST"));
      expect(response.headers.get("allow")).toBe("GET, PUT, DELETE, HEAD");
    });

    it("doesn't match exact paths one by one", async () => {
      const app = new App();
      for (let i = 0; i < 100; i++)
        app.get(`/files/${i}.js`, () => new Response());
      app.get("/users/:id", () => new Response("user"));
      const handle = app.init();
      await handle(request("/files/0.js"));

      const exec = vi.spyOn(URLPattern.prototype, "exec");
      const test = vi.spyOn(URLPattern.prototype, "test");
      expect((await handle(request("/files/99.js"))).status).toBe(200);
      expect((await handle(request("/users/1"))).status).toBe(200);
      expect((await handle(request("/nope"))).status).toBe(404);
      // The one pattern, for /users/1 and twice for /nope (match and Allow).
      expect(exec.mock.calls.length + test.mock.calls.length).toBe(3);
    });

    it("keeps case-insensitive patterns in pattern matching", async () => {
      const app = new App();
      const route = app.get("/hello", () => new Response("hello"));
      route.path = new URLPattern({ pathname: "/hello" }, { ignoreCase: true });
      const handle = app.init();

      expect(await (await handle(request("/HELLO"))).text()).toBe("hello");
      const head = await handle(request("/HELLO", "HEAD"));
      expect(head.status).toBe(200);
      expect(head.body).toBeNull();
      const post = await handle(request("/HELLO", "POST"));
      expect(post.status).toBe(405);
      expect(post.headers.get("allow")).toBe("GET, HEAD");
    });

    it("keeps the path and method of a route plain properties", () => {
      const handler = () => new Response();
      const route = new App().get("/users", handler);

      expect(Object.keys(route)).toEqual([
        "path",
        "method",
        "handler",
        "chain",
      ]);
      expect(Object.assign({}, route).path.pathname).toBe("/users");
      expect(new Proxy(route, {}).path.pathname).toBe("/users");
      // Type-checks only while `Route` has no private members.
      const shaped: Route<AppContext> = {
        path: new URLPattern({ pathname: "/shaped" }),
        method: "GET",
        handler,
        chain: [],
        middleware: () => shaped,
        use: () => shaped,
      };
      expect(shaped.path.pathname).toBe("/shaped");
    });

    it("follows a changed method", async () => {
      const app = new App();
      const route = app.get("/users", () => new Response("users"));
      expect((await app.fetch(request("/users"))).status).toBe(200);
      route.method = "POST";
      expect((await app.fetch(request("/users"))).status).toBe(405);
      expect((await app.fetch(request("/users", "POST"))).status).toBe(200);
    });

    it("does not rebuild another app's index when routes change", async () => {
      const appA = new App();
      for (let i = 0; i < 10; i++) {
        appA.get(`/a/${i}`, () => new Response(`a-${i}`));
      }
      const handleA = appA.init();
      expect((await handleA(request("/a/0"))).status).toBe(200);

      const test = vi.spyOn(URLPattern.prototype, "test");

      const appB = new App();
      const routeB = appB.get("/b", () => new Response("b"));
      appB.group("/v1", [routeB]);
      routeB.path = new URLPattern({ pathname: "/v2/b" });

      test.mockClear();
      expect(await (await handleA(request("/a/9"))).text()).toBe("a-9");
      expect(test).not.toHaveBeenCalled();
    });
  });

  describe("path parameters", () => {
    function params() {
      const app = new App();
      app.get("/blog/:slug", (ctx) => Response.json(ctx.params));
      app.get("/docs/:rest*", (ctx) => Response.json(ctx.params));
      app.get("/posts/:id?", (ctx) =>
        Response.json({
          has: Object.hasOwn(ctx.params ?? {}, "id"),
          id: ctx.params?.id === undefined ? "undefined" : ctx.params.id,
        }),
      );
      return app.init();
    }

    it.each([
      ["/blog/caf%C3%A9", "café"],
      ["/blog/café", "café"],
      ["/blog/a%20b", "a b"],
      ["/blog/%E0%A4%B9%E0%A4%BF", "हि"],
      ["/blog/a%2Fb", "a/b"],
    ])("decodes %s", async (path, slug) => {
      const response = await params()(request(path));
      expect(await response.json()).toEqual({ slug });
    });

    it("decodes once", async () => {
      const response = await params()(request("/blog/50%25"));
      expect(await response.json()).toEqual({ slug: "50%" });
    });

    it("decodes a catch-all parameter and keeps its separators", async () => {
      const response = await params()(request("/docs/a%20b/c"));
      expect(await response.json()).toEqual({ rest: "a b/c" });
    });

    it("keeps an optional parameter that didn't match undefined", async () => {
      const response = await params()(request("/posts"));
      expect(await response.json()).toEqual({ has: true, id: "undefined" });
    });

    it("answers a malformed escape with 400", async () => {
      const response = await params()(request("/blog/%E0%A4%A"));
      expect(response.status).toBe(400);
      expect((await response.json()).message).toBe(
        'The path "/blog/%E0%A4%A" has a malformed escape sequence',
      );
    });

    it("keeps a parameter named __proto__", async () => {
      const app = new App();
      app.get("/p/:__proto__", (ctx) =>
        Response.json({
          has: Object.hasOwn(ctx.params ?? {}, "__proto__"),
          params: ctx.params,
        }),
      );
      const response = await app.init()(request("/p/a%20b"));
      expect(await response.text()).toBe(
        '{"has":true,"params":{"__proto__":"a b"}}',
      );
    });

    it("decodes the parameters of a HEAD request on a GET route", async () => {
      const seen: unknown[] = [];
      const app = new App();
      app.get("/blog/:slug", (ctx) => {
        seen.push(ctx.params);
        return new Response("ok");
      });
      const response = await app.init()(request("/blog/a%20b", "HEAD"));
      expect(response.status).toBe(200);
      expect(seen).toEqual([{ slug: "a b" }]);
    });
  });

  describe("HEAD", () => {
    it("falls back to the GET route without the body", async () => {
      const response = await app()(request("/users", "HEAD"));
      expect(response.status).toBe(200);
      expect(response.headers.get("x-a")).toBe("1");
      expect(response.body).toBeNull();
    });

    it("answers with the status and headers of the GET route", async () => {
      const app = new App();
      app.get(
        "/accepted",
        () =>
          new Response("queued", {
            status: 202,
            statusText: "Accepted",
            headers: { "Content-Type": "text/plain", "X-A": "1" },
          }),
      );
      const handle = app.init();

      const get = await handle(request("/accepted"));
      const head = await handle(request("/accepted", "HEAD"));
      expect(head.status).toBe(get.status);
      expect(head.statusText).toBe(get.statusText);
      expect([...head.headers]).toEqual([...get.headers]);
      expect(head.body).toBeNull();
      expect(await get.text()).toBe("queued");
    });

    it("cancels the body of the GET route", async () => {
      const cancel = vi.fn();
      const app = new App();
      app.get(
        "/stream",
        () => new Response(new ReadableStream({ pull() {}, cancel })),
      );

      const response = await app.init()(request("/stream", "HEAD"));
      expect(response.body).toBeNull();
      await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
    });

    it("runs the middleware of the GET route", async () => {
      const seen: string[] = [];
      const app = new App();
      app.use(async (ctx, next) => {
        seen.push(`app ${ctx.request.method}`);
        return await next();
      });
      app
        .get("/guarded", () => new Response("guarded"))
        .use(async (ctx, next) => {
          seen.push(`route ${ctx.request.method}`);
          const response = await next();
          response.headers.set("X-Route", "1");
          return response;
        });
      app
        .group("/api", [app.get("/a", () => new Response("a"))])
        .use(async (ctx, next) => {
          seen.push(`group ${ctx.request.method}`);
          return await next();
        });
      const handle = app.init();

      const response = await handle(request("/guarded", "HEAD"));
      expect(response.headers.get("x-route")).toBe("1");
      expect(response.body).toBeNull();
      await handle(request("/api/a", "HEAD"));
      expect(seen).toEqual([
        "app HEAD",
        "route HEAD",
        "app HEAD",
        "group HEAD",
      ]);
    });

    it("prefers a HEAD route", async () => {
      const response = await app()(request("/explicit", "HEAD"));
      expect(response.headers.get("x-b")).toBe("2");
    });

    it("answers 404 when there is no GET route either", async () => {
      const response = await app()(request("/nope", "HEAD"));
      expect(response.status).toBe(404);
      expect(response.body).toBeNull();
    });

    it("drops the body of an error from the GET route", async () => {
      const response = await app()(request("/missing", "HEAD"));
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toContain(
        "application/json",
      );
      expect(response.body).toBeNull();
    });

    it("drops the body of a 405", async () => {
      const response = await app()(request("/only-post", "HEAD"));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
      expect(response.body).toBeNull();
    });

    it("drops the body a HEAD route returns", async () => {
      const response = await app()(request("/explicit-body", "HEAD"));
      expect(response.status).toBe(200);
      expect(response.body).toBeNull();
    });
  });

  describe("405", () => {
    it("answers a path that exists for other methods with 405 and Allow", async () => {
      const response = await app()(request("/users", "DELETE"));
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("GET, POST, HEAD");
      expect((await response.json()).message).toBe(
        'The method "DELETE" is not allowed for the path "/users"',
      );
    });

    it("lists only the methods of matching routes", async () => {
      const response = await app()(request("/users/1", "PUT"));
      expect(response.headers.get("allow")).toBe("GET, HEAD");
    });
  });

  describe("duplicates", () => {
    it("warns about the same method and path twice and keeps the first", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const app = new App();
      app.get("/a", () => new Response("first"));
      app.get("/a", () => new Response("second"));
      const handle = app.init();

      expect(await (await handle(request("/a"))).text()).toBe("first");
      expect(warn.mock.calls.flat().join(" ")).toContain(
        "GET /a is registered twice",
      );
    });

    it("warns about grouped routes that end up with the same path", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const app = new App();
      app.get("/api/a", () => new Response("first"));
      app.group("/api", [app.get("/a", () => new Response("second"))]);
      const handle = app.init();

      expect(await (await handle(request("/api/a"))).text()).toBe("first");
      expect(warn.mock.calls.flat().join(" ")).toContain(
        "GET /api/a is registered twice",
      );
    });

    it("allows a grouped route with the path of a route outside the group", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const app = new App();
      app.get("/users", () => new Response("top"));
      app.group("/api", [app.get("/users", () => new Response("api"))]);
      const handle = app.init();

      expect(await (await handle(request("/users"))).text()).toBe("top");
      expect(await (await handle(request("/api/users"))).text()).toBe("api");
      expect(warn).not.toHaveBeenCalled();
    });

    it("warns about duplicates added by APPLICATION_INIT listeners", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const app = new App();
      app.get("/a", () => new Response("first"));
      app.on("application:init", (app) => {
        app.get("/a", () => new Response("second"));
      });
      const handle = app.init();

      expect(await (await handle(request("/a"))).text()).toBe("first");
      expect(warn.mock.calls.flat().join(" ")).toContain(
        "GET /a is registered twice",
      );
    });
  });
});
