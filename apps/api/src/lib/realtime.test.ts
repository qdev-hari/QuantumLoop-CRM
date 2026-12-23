import { afterAll, describe, expect, test } from "bun:test";
import { type LiveSocket, removeSocket, socketCount, tryAddSocket } from "./realtime";

const fake = (): LiveSocket => ({ send() {}, close() {} });

// The tests run inside the first company, so the hub can be called directly.
describe("tryAddSocket", () => {
  const start = socketCount();
  const held: Array<[number, LiveSocket]> = [];
  const add = (user: number, ws: LiveSocket) => {
    const ok = tryAddSocket(user, ws, 2);
    if (ok) held.push([user, ws]);
    return ok;
  };
  const drop = (user: number, ws: LiveSocket) => {
    removeSocket(user, ws);
    held.splice(
      held.findIndex(([u, w]) => u === user && w === ws),
      1,
    );
  };
  const one = [fake(), fake(), fake()];

  afterAll(() => {
    for (const [user, ws] of [...held]) drop(user, ws);
    expect(socketCount()).toBe(start);
  });

  test("a person's third socket is refused when the most is two", () => {
    expect(add(1, one[0]!)).toBe(true);
    expect(add(1, one[1]!)).toBe(true);
    expect(add(1, one[2]!)).toBe(false);
    expect(socketCount()).toBe(start + 2);
  });

  test("another person is counted separately", () => {
    expect(add(2, fake())).toBe(true);
    expect(add(2, fake())).toBe(true);
    expect(socketCount()).toBe(start + 4);
  });

  test("closing one socket makes room for a new one", () => {
    drop(1, one[0]!);
    expect(add(1, one[2]!)).toBe(true);
    expect(socketCount()).toBe(start + 4);
  });
});
