import { BadRequestException } from "../../http/exceptions/bad-request-exception.ts";
import { EntityTooLargeException } from "../../http/exceptions/entity-too-large-exception.ts";
import { HttpException } from "../../http/exceptions/http-exception.ts";
import { UnsupportedMediaTypeException } from "../../http/exceptions/unsupported-media-type-exception.ts";
import type { RequestContext } from "../../http/request.ts";
import type { Middleware, Next } from "../middleware.ts";
import { JSONParser } from "./json-parser.ts";

export interface Parser<T> {
  mimeType: string;
  parse: (buffer: Uint8Array) => T;
}

export interface BodyParserOptions {
  /** Largest accepted body in bytes. Default: 1 MiB. */
  maxBodySize: number;
  /** Parsers by media type. Default: `[JSONParser]`. */
  parsers?: Parser<unknown>[];
  /** @deprecated Misspelled; use `parsers`. */
  paser?: Parser<unknown>[];
  /** Attach the raw request bytes to `ctx.rawContent` (Uint8Array). Default: false. */
  keepRaw?: boolean;
}

const defaultOptions: BodyParserOptions = {
  maxBodySize: 1024 * 1024,
  parsers: [JSONParser],
  keepRaw: false,
};

export function bodyParser(
  parserOptions?: Partial<BodyParserOptions>,
): Middleware {
  const options = { ...defaultOptions, ...parserOptions };
  if (!Number.isFinite(options.maxBodySize) || options.maxBodySize < 0) {
    throw new RangeError("maxBodySize must be a finite non-negative number");
  }
  const parsers =
    parserOptions?.parsers ?? parserOptions?.paser ?? defaultOptions.parsers;
  return async (ctx: RequestContext, next: Next) => {
    if (!ctx.request.body) {
      return next();
    }
    const contentLength = Number(ctx.request.headers.get("content-length"));
    if (contentLength > options.maxBodySize) {
      // Refuse before reading anything, regardless of Content-Type.
      void ctx.request.body.cancel().catch(() => {});
      throw tooLarge(options.maxBodySize);
    }
    const contentType = mediaType(ctx.request.headers.get("content-type"));
    const parser = contentType
      ? parsers?.find((p) => p.mimeType.toLowerCase() === contentType)
      : undefined;
    // Reject unsupported media types before buffering any request bytes.
    // Don't cancel ctx.request.body here: on Node, destroying an unfinished
    // IncomingMessage can close the socket before the 415 response is written.
    if (contentType && typeof parser?.parse !== "function") {
      throw new UnsupportedMediaTypeException(
        "Content type of request not supported",
      );
    }
    // Without a Content-Type or keepRaw, nothing will use the body: don't
    // buffer it into memory only to discard it.
    if (!contentType && !options.keepRaw) {
      return next();
    }
    const buffer = await readToMaxSize(ctx.request.body, options.maxBodySize);
    if (options.keepRaw) {
      ctx.rawContent = buffer;
    }
    if (contentType && parser) {
      try {
        ctx.body = parser.parse(buffer);
      } catch (e) {
        if (e instanceof HttpException) throw e;
        // Keep the parser's error for debugging; the client only gets 400.
        throw Object.assign(
          new BadRequestException(`Malformed ${contentType} request body`),
          { cause: e },
        );
      }
    }
    return next();
  };
}

// The media type of a Content-Type header without its parameters
// (`application/json` for `Application/JSON; charset=utf-8`).
function mediaType(contentType: string | null): string | undefined {
  return contentType?.split(";")[0].trim().toLowerCase() || undefined;
}

function tooLarge(maxBodySize: number): EntityTooLargeException {
  return new EntityTooLargeException(
    `Max. body size of ${maxBodySize} bytes exceeded`,
  );
}

export function readToMaxSize(
  stream: ReadableStream<Uint8Array>,
  maxBodySize: number,
): Promise<Uint8Array> {
  if (
    typeof maxBodySize !== "number" ||
    Number.isNaN(maxBodySize) ||
    maxBodySize < 0
  ) {
    throw new RangeError("maxBodySize must be a non-negative number");
  }
  return readAll(stream.getReader(), maxBodySize);
}

async function readAll(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  maxBodySize: number,
): Promise<Uint8Array> {
  // Chunks are copied into one buffer instead of being kept until the end:
  // each one costs a few hundred bytes of its own, so a body sent in one-byte
  // chunks would take many times `maxBodySize`.
  let buffer = new Uint8Array(0);
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    const needed = length + value.byteLength;
    if (needed > maxBodySize) {
      // Stop the upload instead of leaving the stream locked and unread.
      void reader.cancel().catch(() => {});
      throw tooLarge(maxBodySize);
    }
    if (needed > buffer.byteLength) {
      // Doubling keeps the number of copies low.
      const grown = new Uint8Array(
        Math.min(maxBodySize, Math.max(needed, buffer.byteLength * 2)),
      );
      grown.set(buffer.subarray(0, length));
      buffer = grown;
    }
    buffer.set(value, length);
    length = needed;
  }
  return length === buffer.byteLength ? buffer : buffer.slice(0, length);
}
