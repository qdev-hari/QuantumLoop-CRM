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
    // The menu lays 50% white over it, or 7% where the colour is deep (globals.css).
    const white = b.deep ? 0.07 : 0.5;
    const panel = rail.map((v) => v * (1 - white) + 255 * white);
    expect(contrast(rail, rgb(INKS[b.railInk])), `${b.name} rail`).toBeGreaterThan(4);
    expect(contrast(panel, rgb(INKS[b.panelInk])), `${b.name} panel`).toBeGreaterThan(b.deep ? 6 : 4);
    if (b.deep) expect(b.panelInk, `${b.name} is deep`).toBe("light");
  }
});

test("in dark mode the menu reads on every solid colour under its veil", () => {
  const under = (c: number[], veil: number[], a: number) => c.map((v, i) => v * (1 - a) + (veil[i] ?? 0) * a);
  for (const b of BACKGROUNDS.filter((x) => x.kind === "solid")) {
    const colour = rgb(b.colors[0] as string);
    const rail = under(colour, [0, 0, 0], b.railInk === "dark" ? 0.62 : 0.3); // globals.css, [data-pale]
    const panel = under(colour, [19, 20, 22], 0.78);
    expect(contrast(rail, rgb(INKS.light)), `${b.name} rail`).toBeGreaterThan(4.5);
    expect(contrast(panel, rgb(INKS.light)), `${b.name} panel`).toBeGreaterThan(7);
  }
});

test("every background has its own id", () => {
  expect(new Set(BACKGROUNDS.map((b) => b.id)).size).toBe(BACKGROUNDS.length);
});
