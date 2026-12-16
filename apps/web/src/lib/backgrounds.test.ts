import { expect, test } from "vitest";
import { BACKGROUNDS, type Ink } from "./backgrounds";

const INKS: Record<Ink, string> = { light: "#ffffff", dark: "#16233a" }; // globals.css [data-ink]
const rgb = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
const luminance = (c: number[]) => {
  const [r = 0, g = 0, b = 0] = c.map((v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: number[], b: number[]) => {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

test("the menu reads well on every solid colour", () => {
  for (const b of BACKGROUNDS.filter((x) => x.kind === "solid")) {
    const rail = rgb(b.colors[0] as string);
    const panel = rail.map((v) => (v + 255) / 2); // the panel lays 50% white over it
    expect(contrast(rail, rgb(INKS[b.railInk])), `${b.name} rail`).toBeGreaterThan(4);
    expect(contrast(panel, rgb(INKS[b.panelInk])), `${b.name} panel`).toBeGreaterThan(4);
  }
});

test("every background has its own id", () => {
  expect(new Set(BACKGROUNDS.map((b) => b.id)).size).toBe(BACKGROUNDS.length);
});
