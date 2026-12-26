import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { setEnv } from "../../utils/environment.ts";
import { BadRequestException } from "./bad-request-exception.ts";
import { handleException } from "./handle-exception.ts";
import { InternalServerException } from "./internal-server-exception.ts";
import { NotFoundException } from "./not-found-exception.ts";

afterEach(() => {
  vi.restoreAllMocks();
  setEnv({ HUUMA_LOG_LEVEL: undefined });
});

function spies() {
  return {
    log: vi.spyOn(console, "log").mockImplementation(() => {}),
    error: vi.spyOn(console, "error").mockImplementation(() => {}),
  };
}

describe("handleException logging", () => {
  it("logs client errors at DEBUG level", () => {
    const { log, error } = spies();
    handleException(new NotFoundException("No user 42"));
    expect(error).not.toHaveBeenCalled();
    expect(log.mock.calls[0][0]).toContain("404 No user 42");
  });

  it("hides client errors above DEBUG level", () => {
    setEnv({ HUUMA_LOG_LEVEL: "INFO" });
    const { log, error } = spies();
    handleException(new NotFoundException());
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("logs server errors with their stack at ERROR level", () => {
    setEnv({ HUUMA_LOG_LEVEL: "ERROR" });
    const { error } = spies();
    handleException(new Error("database down"));
    handleException(new InternalServerException("broken"));
    expect(error).toHaveBeenCalledTimes(2);
    expect(error.mock.calls[0][0]).toContain("Error: database down");
    expect(error.mock.calls[0][0]).toContain("handle-exception.test.ts");
    expect(error.mock.calls[1][0]).toContain("broken");
  });

  it("can't be silenced past ERROR for server errors", () => {
    setEnv({ HUUMA_LOG_LEVEL: "FATAL" });
    const { error } = spies();
    handleException(new Error("database down"));
    expect(error).not.toHaveBeenCalled();
  });

  it("logs the causes of client errors", () => {
    const { log } = spies();
    handleException(
      Object.assign(new BadRequestException("Malformed body"), {
        cause: new SyntaxError("Unexpected token"),
      }),
    );
    expect(log.mock.calls[0][0]).toContain(
      "400 Malformed body\nCaused by: Unexpected token",
    );
  });

  it("escapes control characters and newlines in logged error messages", () => {
    const { log } = spies();
    handleException(
      Object.assign(new BadRequestException("Bad\n24.12.2026 FORGED\x1b[31m"), {
        cause: new SyntaxError("Unexpected\r\ntoken"),
      }),
    );
    const line = String(log.mock.calls[0][0]);
    expect(line).toContain(
      "400 Bad\\n24.12.2026 FORGED\\x1b[31m\nCaused by: Unexpected\\r\\ntoken",
    );
  });

  it("keeps a server error's message from forging log lines", () => {
    const { error } = spies();
    handleException(
      Object.assign(new Error("No user x\n24.12.2026 FORGED"), {
        cause: new TypeError("y\nCaused by: FORGED"),
      }),
    );
    const line = String(error.mock.calls[0][0]);
    expect(line).toContain("Error: No user x\\n24.12.2026 FORGED\n    at ");
    expect(line).toContain(
      "\nCaused by: TypeError: y\\nCaused by: FORGED\n    at ",
    );
  });

  it("logs the causes of server errors with their stacks", () => {
    const { error } = spies();
    handleException(
      Object.assign(new InternalServerException(), {
        cause: new TypeError("db is undefined"),
      }),
    );
    const line = String(error.mock.calls[0][0]);
    expect(line).toContain("Caused by: TypeError: db is undefined");
    expect(line.match(/handle-exception\.test\.ts/g)?.length).toBe(2);
  });
});
