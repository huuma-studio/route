import { describe, expect, it } from "vite-plus/test";
import { BadRequestException } from "../../http/exceptions/bad-request-exception.ts";
import { EntityTooLargeException } from "../../http/exceptions/entity-too-large-exception.ts";
import { UnsupportedMediaTypeException } from "../../http/exceptions/unsupported-media-type-exception.ts";
import type { RequestContext } from "../../http/request.ts";
import { bodyParser } from "./body-parser.ts";
import { createJSONParser } from "./json-parser.ts";

const requestOptions = {
  method: "POST",
  headers: {
    "content-type": "application/json",
  },
};

function contextOf(body?: string): RequestContext {
  return {
    request: new Request("https://huuma.studio", { ...requestOptions, body }),
  } as RequestContext;
}

const next = () => Promise.resolve(new Response());

describe("Body Parser:", () => {
  it("parse if body size not exceeds the max size", async () => {
    const ctx = contextOf('"a"');
    await bodyParser({ maxBodySize: 3 })(ctx, next);
    expect(ctx.body).toBe("a");
  });

  it('reject if body exceededs max size with "EntityTooLargeException"', async () => {
    await expect(
      bodyParser({ maxBodySize: 2 })(
        contextOf('"a"'),
        next,
      ) as Promise<Response>,
    ).rejects.toThrow(EntityTooLargeException);
  });

  it("handle undefined body", async () => {
    const ctx = contextOf();
    await bodyParser()(ctx, next);
    expect(ctx.body).toBeUndefined();
  });

  it('"application/json": parse json with body', async () => {
    const json = {
      hello: "world",
    };
    const ctx = contextOf(JSON.stringify(json));
    await bodyParser()(ctx, next);
    expect(ctx.body).toEqual(json);
  });

  it('"application/json": parse empty json body', async () => {
    const ctx = contextOf(JSON.stringify(""));
    await bodyParser()(ctx, next);
    expect(ctx.body).toBe("");
  });

  it('"application/json": reject not json string with "BadRequestException"', async () => {
    await expect(
      bodyParser()(contextOf("peng"), next) as Promise<Response>,
    ).rejects.toThrow(BadRequestException);
  });

  it("keeps the parser's error as the cause", async () => {
    const error = await (
      bodyParser()(contextOf("peng"), next) as Promise<Response>
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as Error).cause).toBeInstanceOf(SyntaxError);
  });
});

describe("Body Parser content type:", () => {
  const withType = (contentType: string) =>
    ({
      request: new Request("https://huuma.studio", {
        method: "POST",
        headers: { "content-type": contentType },
        body: '{"a":1}',
      }),
    }) as RequestContext;

  for (const contentType of [
    "application/json",
    "application/json; charset=utf-8",
    "application/json;charset=utf-8",
    "Application/JSON",
    " application/json ; charset=UTF-8",
  ]) {
    it(`parses "${contentType}"`, async () => {
      const ctx = withType(contentType);
      await bodyParser()(ctx, next);
      expect(ctx.body).toEqual({ a: 1 });
    });
  }

  it('rejects other media types with "UnsupportedMediaTypeException"', async () => {
    await expect(
      bodyParser()(withType("text/plain"), next) as Promise<Response>,
    ).rejects.toThrow(UnsupportedMediaTypeException);
  });

  it("uses custom parsers", async () => {
    const ctx = withType("text/plain; charset=utf-8");
    await bodyParser({
      parsers: [{ mimeType: "text/plain", parse: () => "custom" }],
    })(ctx, next);
    expect(ctx.body).toBe("custom");
  });

  it('still accepts the deprecated "paser" option', async () => {
    const ctx = withType("text/plain");
    await bodyParser({
      paser: [{ mimeType: "text/plain", parse: () => "custom" }],
    })(ctx, next);
    expect(ctx.body).toBe("custom");
  });
});

describe("Body Parser size limit:", () => {
  it("accepts bodies up to 1 MiB by default", async () => {
    const ctx = contextOf(JSON.stringify("x".repeat(1024 * 1024 - 2)));
    await bodyParser()(ctx, next);
    expect(ctx.body).toHaveLength(1024 * 1024 - 2);
  });

  it("rejects a too large Content-Length without reading the body", async () => {
    let pulled = false;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull() {
        pulled = true;
      },
      cancel() {
        cancelled = true;
      },
    });
    const request = new Request("https://huuma.studio", {
      method: "POST",
      headers: { "content-type": "application/json", "content-length": "10" },
      body,
      duplex: "half",
    } as RequestInit);

    await expect(
      bodyParser({ maxBodySize: 5 })(
        { request } as RequestContext,
        next,
      ) as Promise<Response>,
    ).rejects.toThrow(EntityTooLargeException);
    await Promise.resolve();
    expect(pulled).toBe(false);
    expect(cancelled).toBe(true);
  });

  it("cancels the body once it exceeds the max size", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(4));
      },
      cancel() {
        cancelled = true;
      },
    });
    const request = new Request("https://huuma.studio", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);

    await expect(
      bodyParser({ maxBodySize: 10 })(
        { request } as RequestContext,
        next,
      ) as Promise<Response>,
    ).rejects.toThrow(EntityTooLargeException);
    await Promise.resolve();
    expect(cancelled).toBe(true);
  });
});

describe("Body Parser keepRaw:", () => {
  const encoder = new TextEncoder();

  it("does not attach rawContent by default", async () => {
    const ctx = contextOf('"a"');
    await bodyParser()(ctx, next);
    expect(ctx.rawContent).toBeUndefined();
    expect(ctx.body).toBe("a");
  });

  it("attaches rawContent when keepRaw is true", async () => {
    const ctx = contextOf('"hello"');
    await bodyParser({ keepRaw: true })(ctx, next);
    expect(ctx.rawContent).toEqual(encoder.encode('"hello"'));
    expect(ctx.body).toBe("hello");
  });

  it("does not attach rawContent when keepRaw is false", async () => {
    const ctx = contextOf('"a"');
    await bodyParser({ keepRaw: false })(ctx, next);
    expect(ctx.rawContent).toBeUndefined();
    expect(ctx.body).toBe("a");
  });
});

describe("Body Parser security hardening:", () => {
  it("rejects invalid maxBodySize options", () => {
    expect(() => bodyParser({ maxBodySize: Number.NaN })).toThrow(RangeError);
    expect(() => bodyParser({ maxBodySize: -1 })).toThrow(RangeError);
    expect(() => bodyParser({ maxBodySize: Number.POSITIVE_INFINITY })).toThrow(
      RangeError,
    );
  });

  it("rejects unsupported Content-Type before reading the body stream", async () => {
    let pulled = false;
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          pulled = true;
        },
        cancel() {
          cancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request("https://huuma.studio", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body,
      duplex: "half",
    } as RequestInit);

    await expect(
      bodyParser()({ request } as RequestContext, next) as Promise<Response>,
    ).rejects.toThrow(UnsupportedMediaTypeException);
    await Promise.resolve();
    expect(pulled).toBe(false);
    expect(cancelled).toBe(false);
    expect(request.bodyUsed).toBe(false);
  });

  it("still rejects oversized Content-Length when Content-Type is missing and keepRaw is false", async () => {
    let pulled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          pulled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request("https://huuma.studio", {
      method: "POST",
      headers: { "content-length": "100" },
      body,
      duplex: "half",
    } as RequestInit);

    await expect(
      bodyParser({ maxBodySize: 10 })(
        { request } as RequestContext,
        next,
      ) as Promise<Response>,
    ).rejects.toThrow(EntityTooLargeException);
    expect(pulled).toBe(false);
  });

  it("does not buffer the body when Content-Type is missing and keepRaw is false", async () => {
    let pulled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled = true;
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request("https://huuma.studio", {
      method: "POST",
      body,
      duplex: "half",
    } as RequestInit);

    const ctx = { request } as RequestContext;
    await bodyParser()(ctx, next);
    expect(pulled).toBe(false);
    expect(request.bodyUsed).toBe(false);
    expect(ctx.body).toBeUndefined();
  });

  it("strips __proto__ and constructor.prototype keys from JSON bodies by default", async () => {
    const ctx = contextOf(
      '{"__proto__":{"polluted":true},"constructor":{"prototype":{"admin":true}},"nested":{"__proto__":{"x":1},"ok":1},"constructorName":"ok"}',
    );
    await bodyParser()(ctx, next);
    const parsed = ctx.body as Record<string, unknown>;
    expect(Object.hasOwn(parsed, "__proto__")).toBe(false);
    expect(Object.hasOwn(parsed, "constructor")).toBe(false);
    expect(parsed.constructorName).toBe("ok");
    const nested = parsed.nested as Record<string, unknown>;
    expect(Object.hasOwn(nested, "__proto__")).toBe(false);
    expect(nested.ok).toBe(1);
  });

  it("rejects __proto__ when protoAction is 'error'", async () => {
    const ctx = contextOf('{"__proto__":{"polluted":true}}');
    await expect(
      bodyParser({ parsers: [createJSONParser({ protoAction: "error" })] })(
        ctx,
        next,
      ) as Promise<Response>,
    ).rejects.toThrow(BadRequestException);
  });

  it("rejects invalid UTF-8 byte sequences with BadRequestException", async () => {
    const invalidUtf8 = new Uint8Array([0x22, 0xff, 0xfe, 0x22]);
    const ctx = {
      request: new Request("https://huuma.studio", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: invalidUtf8,
      }),
    } as RequestContext;
    await expect(bodyParser()(ctx, next) as Promise<Response>).rejects.toThrow(
      BadRequestException,
    );
  });
});
