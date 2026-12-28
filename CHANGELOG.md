# Changelog

All notable changes to `@huuma/route` are listed here, starting with 0.3.2. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.3.4] - 2026-12-28

### Added

- `securityHeaders()` middleware (`@huuma/route/middleware/security-headers`), which sets `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy` and, on HTTPS, `Strict-Transport-Security` on responses, including error responses, without overwriting headers a route sets. `Content-Security-Policy`, `Permissions-Policy` and `Cross-Origin-Opener-Policy` are optional. ([#44](https://github.com/huuma-studio/route/pull/44))
- `csrf()` middleware (`@huuma/route/middleware/csrf`), which answers cross-site `POST`, `PUT`, `PATCH` and `DELETE` requests with 403, based on `Sec-Fetch-Site` and `Origin`. `trustedOrigins` allows other origins. ([#44](https://github.com/huuma-studio/route/pull/44))
- `maxParams` option for `getSearchParams()`. ([#43](https://github.com/huuma-studio/route/pull/43))

### Changed

- Routes without parameters or wildcards are looked up by path instead of matched one by one, so apps with many routes or static files answer faster. The first registered route still wins. ([#29](https://github.com/huuma-studio/route/pull/29))
- Query parameters are parsed when `ctx.search` is first read. Reading it answers 400 for a request with more than 10,000 of them. ([#43](https://github.com/huuma-studio/route/pull/43))
- Newlines in the messages of logged server errors are escaped, so a multi-line message takes one line. ([#48](https://github.com/huuma-studio/route/pull/48))

### Fixed

- `bodyParser()` no longer uses many times `maxBodySize` of memory for a body sent in tiny chunks. ([#46](https://github.com/huuma-studio/route/pull/46))
- The Node adapter cancels the response body when the client disconnects before the response starts, instead of leaving file handles open and logging an error. On HTTP/2, `writeResponse()` no longer hangs then. ([#47](https://github.com/huuma-studio/route/pull/47))
- Untrusted input in the message of a server error can't forge log lines through the logged stack. ([#48](https://github.com/huuma-studio/route/pull/48))

## [0.3.3] - 2026-12-27

### Breaking

- `loadStaticFiles` and `serveFile` skip symlinks whose resolved targets escape the static root or violate the `dotfiles` policy, and `registerStaticFiles` throws a `RangeError` for paths containing `..` or leading slashes. Unknown file extensions fall back to `application/octet-stream` instead of `text/plain`. ([#35](https://github.com/huuma-studio/route/pull/35))
- `toRequest()` in `@huuma/route/node` keeps only the path and query of absolute-form request targets instead of letting them override the scheme or host, and rejects mismatched HTTP/2 `:authority` and `Host` headers with a `TypeError` (400 in `serve()`). ([#34](https://github.com/huuma-studio/route/pull/34))
- `redirectToWithoutSlash` responds with a relative `Location` header (with repeated leading slashes collapsed) instead of an absolute URL echoing the request origin. ([#34](https://github.com/huuma-studio/route/pull/34))
- `Cors()` throws a `TypeError` when `allowCredentials: true` is combined with `"null"`, emits literal `Access-Control-Allow-Origin: *` unconditionally when `"*"` is configured (instead of reflecting `Origin`), and sends `Access-Control-Allow-Methods` and `Access-Control-Allow-Headers` on preflight responses only. ([#37](https://github.com/huuma-studio/route/pull/37))
- `handleException()` redacts `5xx` `HttpException` messages and error details to `"Internal Server Error"` when `isProd()` is true while still logging the full error server-side. ([#39](https://github.com/huuma-studio/route/pull/39))

### Added

- Runtime-neutral `allowedHosts(hosts)` middleware (`@huuma/route/middleware/allowed-hosts`) for validating request hosts across Deno, Bun, Node.js and Cloudflare Workers. ([#40](https://github.com/huuma-studio/route/pull/40))
- `allowedHosts`, numeric `trustProxy` hop count, and Node server limit options (`headersTimeout`, `requestTimeout`, `keepAliveTimeout`, `connectionsCheckingInterval`, `maxHeaderSize`) on `@huuma/route/node`. ([#34](https://github.com/huuma-studio/route/pull/34))
- `createJSONParser({ protoAction })` in `@huuma/route/middleware/body-parser/json-parser` for configurable prototype-pollution handling (`"remove"` by default, `"error"` or `"ignore"`). ([#36](https://github.com/huuma-studio/route/pull/36))
- `sanitizeLogValue()` in `@huuma/route/utils/logger` for escaping control characters and newlines before log interpolation. ([#38](https://github.com/huuma-studio/route/pull/38))

### Fixed

- `bodyParser()` checks `Content-Length` and `Content-Type` before buffering request bodies, validates `maxBodySize`, strips `__proto__` and `constructor.prototype` keys in `JSONParser` by default, and rejects invalid UTF-8 sequences with 400. ([#36](https://github.com/huuma-studio/route/pull/36))
- Static file serving sets `X-Content-Type-Options: nosniff`, hashes content and large-file metadata ETags with SHA-256 (avoiding raw device/inode disclosure), bounds the ETag cache, and makes `mimeTypeByExtension()` case-insensitive while fixing `.htm`, `.odt` and `.ts` entries. ([#35](https://github.com/huuma-studio/route/pull/35))
- The logger escapes control characters, carriage returns, ANSI escape sequences and Unicode line separators in emitted logs, and exception and request loggers sanitize untrusted error messages and request paths. ([#38](https://github.com/huuma-studio/route/pull/38))
- `RequestContext` initializes its internal state with a null prototype (`Object.create(null)`), and `handleException()` sets default `X-Content-Type-Options: nosniff` and `Cache-Control: no-store` headers without mutating shared exception instances. ([#39](https://github.com/huuma-studio/route/pull/39))

## [0.3.2] - 2026-11-15

### Breaking

- `HttpMethod`, `HttpStatus`, `HookType` and `LogLevel` are const objects with a type of the same name instead of enums, so Node.js can run the source with type stripping. Values such as `HttpMethod.GET` work as before. ([#18](https://github.com/huuma-studio/route/pull/18))
- `Cors()` throws a `TypeError` for `allowedCorsDomains: ["*"]` combined with `allowCredentials: true`, which let any website send credentialed requests and read the responses. List the allowed origins instead. ([#28](https://github.com/huuma-studio/route/pull/28))
- `loadStaticFiles` skips files and directories whose names start with a dot, such as `.env` and `.git`, except `.well-known`. Pass `dotfiles: true` to serve them as before. ([#27](https://github.com/huuma-studio/route/pull/27))
- Route parameters are percent-decoded once, so `/blog/caf%C3%A9` gives `café`. Apps that decode them again now decode twice. A malformed escape answers 400. ([#31](https://github.com/huuma-studio/route/pull/31))
- `serve()` on Node closes the remaining connections after a `shutdownTimeout` grace period, 30 seconds by default. `shutdown()` and `finished` resolve with `{ forced }` instead of `void`, so an explicit `Promise<void>` annotation on them no longer type-checks. ([#25](https://github.com/huuma-studio/route/pull/25))

### Added

- `shutdownTimeout` option for `serve()`, and `{ forced }`, which says whether the deadline had to close connections. ([#25](https://github.com/huuma-studio/route/pull/25))
- `trustProxy` option for the Node adapter, which takes the scheme from `X-Forwarded-Proto`. ([#14](https://github.com/huuma-studio/route/pull/14))
- `dotfiles` option for `loadStaticFiles`. ([#27](https://github.com/huuma-studio/route/pull/27))
- `HttpStatus.TEMPORARY_REDIRECT`, `PERMANENT_REDIRECT` and `EXPECTATION_FAILED`. The misspelled names stay as deprecated aliases. ([#18](https://github.com/huuma-studio/route/pull/18))
- Static files support caching headers and range requests, and stream their responses by default. ([#17](https://github.com/huuma-studio/route/pull/17), [#24](https://github.com/huuma-studio/route/pull/24))

### Changed

- A request for a path whose routes don't allow the method answers 405 with an `Allow` header. HEAD requests use the GET route, and each route is matched once per request. ([#16](https://github.com/huuma-studio/route/pull/16), [#30](https://github.com/huuma-studio/route/pull/30))
- Route group middleware runs once per request, in registration order. ([#21](https://github.com/huuma-studio/route/pull/21))
- CORS answers preflight requests and adds its headers to every response. ([#15](https://github.com/huuma-studio/route/pull/15))
- Exceptions are logged through the logger, colors are used only in terminals, and query strings stay out of the logs. ([#11](https://github.com/huuma-studio/route/pull/11))

### Deprecated

- `RouteGroup.link`. Use `use` or middleware instead. ([#23](https://github.com/huuma-studio/route/pull/23))

### Fixed

- Static files serve any file name and answer 404 for missing files. ([#17](https://github.com/huuma-studio/route/pull/17))
- Grouped routes can have the same path as an ungrouped route. ([#26](https://github.com/huuma-studio/route/pull/26))
- Query parameters are parsed in one pass and can't reach object prototypes, such as `?__proto__=…`. ([#19](https://github.com/huuma-studio/route/pull/19), [#22](https://github.com/huuma-studio/route/pull/22))
- Requests are blocked after the application failed to initialize. ([#20](https://github.com/huuma-studio/route/pull/20))
- Request hooks run before the request state is cleared, and stay alive on Cloudflare Workers. ([#12](https://github.com/huuma-studio/route/pull/12))
- Exceptions keep their message in stack traces and send their headers. ([#8](https://github.com/huuma-studio/route/pull/8))
- The body parser accepts `Content-Type` parameters and answers malformed bodies with 400. ([#9](https://github.com/huuma-studio/route/pull/9))
- `redirectToWithoutSlash` keeps the query string. ([#10](https://github.com/huuma-studio/route/pull/10))

[0.3.4]: https://jsr.io/@huuma/route@0.3.4
[0.3.3]: https://jsr.io/@huuma/route@0.3.3
[0.3.2]: https://jsr.io/@huuma/route@0.3.2
