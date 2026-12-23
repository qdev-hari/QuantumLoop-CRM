import { describe, expect, test } from "bun:test";
import { defaultListenHost } from "./env";

describe("defaultListenHost", () => {
  test("production listens on this machine only; elsewhere on every address", () => {
    expect(defaultListenHost("production")).toBe("127.0.0.1");
    expect(defaultListenHost("development")).toBe("0.0.0.0");
    expect(defaultListenHost("test")).toBe("0.0.0.0");
  });
});
