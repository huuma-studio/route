import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { App } from "../app.ts";
import { BadRequestException } from "./exceptions/bad-request-exception.ts";
import { getSearchParams } from "./request.ts";

afterEach(() => vi.restoreAllMocks());

describe("query parsing", () => {
  it("preserves values, decoding and duplicate order", () => {
    const result = getSearchParams(
      new Request(
        "http://localhost/?tag=one&empty=&tag=two&name=A+B&tag=three&constructor=own",
      ),
    );
    expect(result).toEqual({
      tag: ["one", "two", "three"],
      empty: "",
      name: "A B",
      constructor: "own",
    });
  });

  for (const distinct of [false, true]) {
    it(`avoids repeated full-query scans for ${distinct ? "distinct" : "repeated"} keys`, () => {
      const count = 4_000;
      const query = Array.from(
        { length: count },
        (_, index) => `${distinct ? `key${index}` : "key"}=${index}`,
      ).join("&");
      // Count full scans instead of asserting a machine-dependent time limit.
      const getAll = vi.spyOn(URLSearchParams.prototype, "getAll");
      const result = getSearchParams(new Request(`http://localhost/?${query}`));
      if (distinct) {
        expect(Object.keys(result)).toHaveLength(count);
        expect(result.key3999).toBe("3999");
      } else {
        expect(result.key).toEqual(
          Array.from({ length: count }, (_, index) => String(index)),
        );
      }
      expect(getAll.mock.calls.length).toBeLessThanOrEqual(1);
    });
  }

  it("rejects query strings exceeding maxParams with BadRequestException", () => {
    const query = "a=1&b=2&c=3";
    expect(
      getSearchParams(new Request(`http://localhost/?${query}`), {
        maxParams: 3,
      }),
    ).toEqual({ a: "1", b: "2", c: "3" });
    expect(() =>
      getSearchParams(new Request(`http://localhost/?${query}`), {
        maxParams: 2,
      }),
    ).toThrow(BadRequestException);
    expect(() =>
      getSearchParams(new Request("http://localhost/?a=1"), { maxParams: -1 }),
    ).toThrow(RangeError);
  });

  it("parses ctx.search lazily so routes that never read it skip query parsing", async () => {
    const app = new App();
    app.get("/no-search", () => new Response("ok"));
    app.get("/with-search", (ctx) => Response.json(ctx.search));
    const handle = app.init();

    // More than the 10,000 default limit: skipped on 404 and routes that don't read ctx.search.
    const hugeQuery = Array.from({ length: 10_001 }, (_, i) => `k${i}=1`).join(
      "&",
    );
    expect(
      (await handle(new Request(`http://localhost/no-search?${hugeQuery}`)))
        .status,
    ).toBe(200);
    expect(
      (await handle(new Request(`http://localhost/missing?${hugeQuery}`)))
        .status,
    ).toBe(404);
    expect(
      (await handle(new Request(`http://localhost/with-search?${hugeQuery}`)))
        .status,
    ).toBe(400);
  });
});
