import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { Http2ServerRequest, Http2ServerResponse } from "node:http2";
import type { AddressInfo, Socket } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { ProtocolConnectionInfo } from "../protocol.ts";
import { formatError } from "../utils/format-error.ts";
import { error, info } from "../utils/logger.ts";

/** Anything with a standard fetch handler, such as an `App`. */
export type FetchHandler = {
  fetch(
    request: Request,
    info: ProtocolConnectionInfo,
  ): Response | Promise<Response>;
};

export type ServeOptions = {
  /** Defaults to `8000`. Use `0` for a random free port. */
  port?: number;
  /** Defaults to `"0.0.0.0"`. */
  hostname?: string;
  /**
   * Stops the server when aborted. If it aborts before the server is
   * listening, `serve` rejects with the abort reason and no server stays open.
   */
  signal?: AbortSignal;
  /**
   * Grace period in milliseconds after shutdown starts, before remaining
   * connections are forcibly closed. Default: 30_000. Use 0 for no grace
   * period. Must be an integer between 0 and 2_147_483_647.
   */
  shutdownTimeout?: number;
  /** Maximum time in milliseconds to receive the complete HTTP headers. */
  headersTimeout?: number;
  /** Maximum time in milliseconds to receive the entire request. */
  requestTimeout?: number;
  /** Idle keep-alive timeout in milliseconds before closing a socket. */
  keepAliveTimeout?: number;
  /**
   * Interval in milliseconds at which Node checks `headersTimeout` and
   * `requestTimeout`. Defaults to Node's 30_000 ms, or half the shortest
   * positive `headersTimeout` / `requestTimeout` when smaller.
   */
  connectionsCheckingInterval?: number;
  /** Maximum length of request headers in bytes. */
  maxHeaderSize?: number;
} & ToRequestOptions;

export type ToRequestOptions = {
  /**
   * Takes the scheme from the `X-Forwarded-Proto` header, which a reverse
   * proxy or load balancer that terminates TLS sets, so `request.url` (and
   * redirects built from it) keep `https`.
   *
   * - `false` (default): ignore `X-Forwarded-Proto`.
   * - `true`: read the leftmost value (safe only when the edge proxy strips or
   *   overwrites client-supplied `X-Forwarded-Proto` headers).
   * - positive integer `n`: trust `n` proxy hops from the right (safe when
   *   proxies append to `X-Forwarded-Proto`).
   */
  trustProxy?: boolean | number;
  /**
   * Allowed `Host` / `:authority` values (case-insensitive), such as
   * `["example.com", "example.com:8000"]`. When set, requests with missing or
   * unlisted hosts are rejected with a `TypeError` (answered as `400 Bad
   * Request` by `serve`).
   */
  allowedHosts?: string[];
};

/** How a server shut down. */
export type ShutdownResult = {
  /**
   * `true` when connections were still open at the `shutdownTimeout`
   * deadline and were closed forcibly, cutting off their requests. `false`
   * when every connection finished or was idle in time.
   */
  forced: boolean;
};

export type NodeServer = {
  hostname: string;
  port: number;
  /**
   * Resolves once the server is closed, with the same result as
   * `shutdown()`, also when the server's `signal` shut it down.
   */
  finished: Promise<ShutdownResult>;
  /**
   * Stops accepting connections, lets requests finish during the configured
   * grace period, then closes any remaining connections. Resolves once
   * closed, with whether the deadline had to close connections. Repeated
   * calls return the same promise.
   */
  shutdown(): Promise<ShutdownResult>;
};

/**
 * A request from `node:http`, or from `node:http2`'s compatibility API (what
 * a server created with `allowHTTP1`, such as Vite's with `server.https`,
 * passes for HTTP/2 requests).
 */
export type NodeRequest = IncomingMessage | Http2ServerRequest;

/** The response that belongs to a {@link NodeRequest}. */
export type NodeResponse = ServerResponse | Http2ServerResponse;

const BODYLESS_METHODS = new Set(["GET", "HEAD"]);

// A host that can't change the URL's path, such as `example.com:8000`.
const VALID_HOST = /^[^\s/?#@\\]+$/;

// Absolute-form request targets, as proxies send them (`http://host/path`).
const ABSOLUTE_FORM = /^https?:\/\//i;

// Connection-specific headers, which HTTP/2 doesn't allow (RFC 9113, 8.2.2).
const HTTP1_ONLY_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
]);

/**
 * Serves a fetch handler with `node:http`, like `Deno.serve` does on Deno.
 * Resolves once the server is listening.
 */
export function serve(
  handler: FetchHandler,
  options?: ServeOptions,
): Promise<NodeServer> {
  const signal = options?.signal;
  if (signal?.aborted) return Promise.reject(signal.reason);
  const shutdownTimeout = options?.shutdownTimeout ?? 30_000;
  if (
    !Number.isInteger(shutdownTimeout) ||
    shutdownTimeout < 0 ||
    shutdownTimeout > 2_147_483_647
  ) {
    return Promise.reject(
      new RangeError(
        "shutdownTimeout must be an integer between 0 and 2147483647",
      ),
    );
  }
  const validationError = validateServerOptions(options);
  if (validationError) return Promise.reject(validationError);

  // Passing `requestTimeout: 0` into `createServer` would make Node compute
  // `headersTimeout = Math.min(60_000, 0) = 0`, silently disabling Slowloris
  // protection; keep Node's 60s default unless `headersTimeout` was set.
  const headersTimeout =
    options?.headersTimeout ??
    (options?.requestTimeout === 0 ? 60_000 : undefined);
  const shortestTimeout = [headersTimeout, options?.requestTimeout].filter(
    (value): value is number => value !== undefined && value > 0,
  );
  // Node checks headersTimeout and requestTimeout on a periodic sweep whose
  // default interval is 30s; shorten it automatically for tighter timeouts.
  const connectionsCheckingInterval =
    options?.connectionsCheckingInterval ??
    (shortestTimeout.length
      ? Math.min(
          30_000,
          Math.max(1, Math.floor(Math.min(...shortestTimeout) / 2)),
        )
      : undefined);

  const server = createServer(
    {
      ...(options?.maxHeaderSize !== undefined
        ? { maxHeaderSize: options.maxHeaderSize }
        : {}),
      ...(headersTimeout !== undefined ? { headersTimeout } : {}),
      ...(options?.requestTimeout !== undefined
        ? { requestTimeout: options.requestTimeout }
        : {}),
      ...(options?.keepAliveTimeout !== undefined
        ? { keepAliveTimeout: options.keepAliveTimeout }
        : {}),
      ...(connectionsCheckingInterval !== undefined
        ? { connectionsCheckingInterval }
        : {}),
    },
    (req, res) => {
      void respond(handler, req, res, {
        trustProxy: options?.trustProxy,
        allowedHosts: options?.allowedHosts,
      });
    },
  );

  // Open connections, to tell at the deadline whether any are left to close.
  const sockets = new Set<Socket>();
  server.on("connection", (socket: Socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });

  let shutdownTimer: ReturnType<typeof setTimeout> | undefined;
  let forced = false;
  const finished = new Promise<ShutdownResult>((resolve) => {
    server.once("close", () => {
      clearTimeout(shutdownTimer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ forced });
    });
  });
  // Tracked here because `server.listening` turns true before the listen
  // callback on Bun; closing then would skip the callback.
  let started = false;
  const shutdown = (): Promise<ShutdownResult> => {
    if (started) {
      started = false;
      // Start the deadline only once. It must not keep an otherwise closed
      // server alive, and the close event clears it after graceful completion.
      shutdownTimer = setTimeout(() => {
        // Idle connections were destroyed when the shutdown started, but
        // their close events may still be pending.
        forced = [...sockets].some((socket) => !socket.destroyed);
        server.closeAllConnections();
      }, shutdownTimeout);
      shutdownTimer.unref();
      server.close();
      server.closeIdleConnections();
    }
    return finished;
  };
  const onAbort = () => void shutdown();
  signal?.addEventListener("abort", onAbort, { once: true });

  return new Promise((resolve, reject) => {
    const onError = (error: Error) => {
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    };
    server.once("error", onError);
    server.listen(options?.port ?? 8000, options?.hostname ?? "0.0.0.0", () => {
      server.off("error", onError);
      started = true;
      // Aborted while starting: the abort listener found nothing to close yet.
      if (signal?.aborted) {
        void shutdown();
        reject(signal.reason);
        return;
      }
      const address = server.address() as AddressInfo;
      info("NODE", `Listening on http://${address.address}:${address.port}/`);
      resolve({
        hostname: address.address,
        port: address.port,
        finished,
        shutdown,
      });
    });
  });
}

async function respond(
  handler: FetchHandler,
  req: IncomingMessage,
  res: ServerResponse,
  options: ToRequestOptions,
): Promise<void> {
  const controller = new AbortController();
  res.once("close", () => {
    if (!res.writableFinished) controller.abort();
  });

  let request: Request;
  try {
    request = toRequest(req, controller.signal, options);
  } catch {
    // A request target or method that a web Request can't represent.
    res.writeHead(400);
    res.end();
    return;
  }

  try {
    const response = await handler.fetch(request, {
      remoteAddr: {
        transport: "tcp",
        hostname: req.socket.remoteAddress,
        port: req.socket.remotePort,
      },
    });
    await writeResponse(response, res);
  } catch (e) {
    // A failure fails this request only, never the server.
    error("NODE", formatError(e));
    if (res.headersSent) {
      // The body failed while streaming: the client gets a truncated
      // response.
      res.destroy();
    } else {
      res.writeHead(500);
      res.end();
    }
  }
}

/**
 * Converts a Node request into a web `Request` with a streamed body, for
 * serving a fetch handler from your own Node server or middleware.
 *
 * The URL's host is HTTP/2's `:authority` or the `Host` header, as long as it
 * can't change the path; otherwise it is `localhost` (or rejected when
 * `allowedHosts` is set). The scheme is `https` for requests over TLS, or from
 * `X-Forwarded-Proto` when `trustProxy` is enabled. A path that starts with
 * `//` stays a path, the target `*` (`OPTIONS *`) becomes the path `/*`, and
 * an absolute-form target (`http://host/path`) keeps only its path and query
 * so it can't override the connection's scheme or host.
 *
 * `signal` becomes the request's signal; abort it when the client goes away.
 *
 * @throws {TypeError} For a request target that is neither a path, an
 * absolute `http:`/`https:` URL nor `*`, for mismatched `:authority`/`Host`
 * headers, for a host not in `allowedHosts`, and, on Node.js, for a method a
 * web `Request` doesn't allow (`CONNECT`, `TRACE`). Answer those with
 * `400 Bad Request`.
 */
export function toRequest(
  req: NodeRequest,
  signal: AbortSignal,
  options?: ToRequestOptions,
): Request {
  validateTrustProxy(options?.trustProxy);

  const headers = new Headers();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i];
    // HTTP/2 pseudo-headers (`:path`) aren't valid header names.
    if (!name.startsWith(":")) headers.append(name, req.rawHeaders[i + 1]);
  }

  // Prefer HTTP/2 `:authority` over `Host`, and reject mismatched pairs
  // (RFC 9113, 8.3.1).
  const authority = req.headers[":authority"];
  const hostHeader = req.headers.host;
  if (
    typeof authority === "string" &&
    typeof hostHeader === "string" &&
    authority.toLowerCase() !== hostHeader.toLowerCase()
  ) {
    throw new TypeError("Mismatched :authority and Host headers");
  }
  const rawHost = [authority, hostHeader].find(
    (value): value is string =>
      typeof value === "string" && VALID_HOST.test(value),
  );
  if (options?.allowedHosts !== undefined) {
    const allowed = options.allowedHosts.some(
      (entry) =>
        rawHost !== undefined && entry.toLowerCase() === rawHost.toLowerCase(),
    );
    if (!allowed) {
      throw new TypeError(`Host not allowed: ${JSON.stringify(rawHost ?? "")}`);
    }
  }
  const host = rawHost ?? "localhost";
  // The scheme matters for redirects an app builds from `request.url`.
  const scheme =
    (options?.trustProxy
      ? forwardedProto(req, options.trustProxy)
      : undefined) ??
    ((req.socket as { encrypted?: boolean } | undefined)?.encrypted
      ? "https"
      : "http");
  const method = req.method ?? "GET";
  const hasBody = !BODYLESS_METHODS.has(method);

  // Concatenate instead of resolving against a base URL, so a target such as
  // `//foo/bar` stays a path instead of becoming the host `foo`.
  const target = req.url ?? "/";
  let url: string;
  if (target === "*") {
    url = `${scheme}://${host}/*`;
  } else if (target.startsWith("/")) {
    url = `${scheme}://${host}${target}`;
  } else if (ABSOLUTE_FORM.test(target)) {
    // Only take the path and query so an absolute-form target can't spoof the
    // scheme (bypassing `trustProxy: false`) or inject an untrusted host.
    const parsed = new URL(target);
    if (parsed.username || parsed.password) {
      throw new TypeError("Credentials are not allowed in request target");
    }
    url = `${scheme}://${host}${parsed.pathname}${parsed.search}`;
  } else {
    throw new TypeError(`Invalid request target: ${JSON.stringify(target)}`);
  }

  return new Request(url, {
    method,
    headers,
    signal,
    body: hasBody
      ? (Readable.toWeb(req) as unknown as ReadableStream<Uint8Array>)
      : null,
    // Required by Node's fetch for streaming request bodies.
    ...(hasBody ? { duplex: "half" } : {}),
  } as RequestInit);
}

/**
 * Writes a web `Response` to a Node response, streaming its body. Each
 * cookie gets its own `Set-Cookie` header.
 *
 * Resolves once the body is written, or when the client goes away before or
 * while it streams. Rejects with the body's error if the body fails while
 * streaming; the headers were sent by then, so destroy `res` to end the
 * truncated response.
 *
 * @throws {TypeError} For a network error response (`Response.error()`),
 * before anything is written, so you can still send an error response.
 */
export async function writeResponse(
  response: Response,
  res: NodeResponse,
): Promise<void> {
  if (response.type === "error") {
    throw new TypeError("The fetch handler returned a network error response");
  }
  const http2 = isHttp2(res);
  if (http2 ? res.stream.destroyed : res.destroyed) {
    // The client is already gone. A pipeline to a closed response doesn't
    // cancel the body, so release what it holds here, such as a file handle.
    await response.body?.cancel().catch(() => {});
    return;
  }
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, name) => {
    if (name === "set-cookie" || (http2 && HTTP1_ONLY_HEADERS.has(name))) {
      return;
    }
    headers[name] = value;
  });
  // Headers would join the cookies with ", ".
  const cookies = response.headers.getSetCookie();
  if (cookies.length) headers["set-cookie"] = cookies;

  // HTTP/2 has no status message, and an empty one on HTTP/1 would replace
  // the standard reason phrase (`200 OK`) with nothing.
  if (http2) {
    res.writeHead(response.status, headers);
  } else if (response.statusText) {
    res.writeHead(response.status, response.statusText, headers);
  } else {
    res.writeHead(response.status, headers);
  }

  if (!response.body) {
    res.end();
    return;
  }
  try {
    await pipeline(
      Readable.fromWeb(
        response.body as unknown as NodeReadableStream<Uint8Array>,
      ),
      res,
    );
  } catch (e) {
    // The client went away. The pipeline already cancelled the body.
    if ((e as { code?: string }).code === "ERR_STREAM_PREMATURE_CLOSE") return;
    throw e;
  }
}

function forwardedProto(
  req: NodeRequest,
  trustProxy: true | number,
): "http" | "https" | undefined {
  const header = req.headers["x-forwarded-proto"];
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (!raw) return undefined;
  // Keep blank entries intact so empty commas never shift hop indices.
  const values = raw.split(",").map((part) => part.trim().toLowerCase());
  // `true` reads the leftmost value (assuming the edge proxy strips client
  // headers); a hop count `n` reads the n-th proxy from the right, falling
  // back to the socket if fewer than `n` entries were forwarded.
  const index = trustProxy === true ? 0 : values.length - trustProxy;
  if (index < 0) return undefined;
  const value = values[index];
  return value === "http" || value === "https" ? value : undefined;
}

function validateTrustProxy(trustProxy: boolean | number | undefined): void {
  if (
    typeof trustProxy === "number" &&
    (!Number.isInteger(trustProxy) || trustProxy < 0)
  ) {
    throw new RangeError(
      "trustProxy must be a boolean or a non-negative integer",
    );
  }
}

function validateServerOptions(
  options: ServeOptions | undefined,
): RangeError | undefined {
  try {
    validateTrustProxy(options?.trustProxy);
  } catch (e) {
    return e as RangeError;
  }
  for (const name of [
    "headersTimeout",
    "requestTimeout",
    "keepAliveTimeout",
  ] as const) {
    const value = options?.[name];
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
      return new RangeError(`${name} must be a non-negative integer`);
    }
  }
  for (const name of [
    "maxHeaderSize",
    "connectionsCheckingInterval",
  ] as const) {
    const value = options?.[name];
    if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
      return new RangeError(`${name} must be a positive integer`);
    }
  }
  return undefined;
}

function isHttp2(res: NodeResponse): res is Http2ServerResponse {
  return "stream" in res;
}
