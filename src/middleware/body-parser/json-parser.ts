import { BadRequestException } from "../../http/exceptions/bad-request-exception.ts";
import type { Parser } from "./body-parser.ts";

export type ProtoAction = "remove" | "error" | "ignore";

export interface JSONParserOptions {
  /**
   * How to handle prototype-pollution keys (`__proto__`, or `constructor`
   * containing `prototype`) in parsed JSON objects. Default: `"remove"`.
   */
  protoAction?: ProtoAction;
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function isForbiddenProtoKey(key: string, value: unknown): boolean {
  if (key === "__proto__") return true;
  return (
    key === "constructor" &&
    typeof value === "object" &&
    value !== null &&
    Object.hasOwn(value, "prototype")
  );
}

/** Creates an `application/json` body parser with prototype-pollution protection. */
export function createJSONParser(options?: JSONParserOptions): Parser<unknown> {
  const protoAction = options?.protoAction ?? "remove";
  return {
    mimeType: "application/json",
    parse: (buffer: Uint8Array) => {
      const text = utf8Decoder.decode(buffer);
      if (protoAction === "ignore") {
        return JSON.parse(text);
      }
      return JSON.parse(text, (key, value: unknown) => {
        if (isForbiddenProtoKey(key, value)) {
          if (protoAction === "error") {
            throw new BadRequestException(
              "Forbidden prototype property in application/json request body",
            );
          }
          return undefined;
        }
        return value;
      });
    },
  };
}

export const JSONParser: Parser<unknown> = createJSONParser();
