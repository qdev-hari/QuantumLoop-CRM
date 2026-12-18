import { MutationObserver } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { send } from "./api";
import { isOffline } from "./online";
import { queryClient } from "./query";

const online = (on: boolean) => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(on);
  window.dispatchEvent(new Event(on ? "online" : "offline"));
};
const lost = () => vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
const answers = () => vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));

afterEach(async () => {
  answers();
  await send("/api/x");
  online(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("offline, a save fails at once and says nothing was saved", async () => {
  online(false);
  lost();
  const save = new MutationObserver(queryClient, {
    mutationFn: () => send("/api/x", { method: "POST" }),
    meta: { silent: true },
  });
  await expect(save.mutate()).rejects.toThrow("nothing was sent or saved");
});

test("with a network but no answer, it only says it may not have been saved", async () => {
  lost();
  await expect(send("/api/x", { method: "POST" })).rejects.toThrow("may not have been saved");
  await expect(send("/api/x")).rejects.toThrow("No connection");
  expect(isOffline()).toBe(true);
  answers();
  await send("/api/x");
  expect(isOffline()).toBe(false);
});
