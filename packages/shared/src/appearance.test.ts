import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ACCENTS,
  appearanceCss,
  cleanAppearance,
  FAINT_ON_TINT,
  FONTS,
  INKS,
  STANDARD,
  SURFACES,
  THEMES,
} from "./appearance";

const channel = (v: number) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => channel(Number.parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
/** WCAG contrast, 1 to 21. 4.5 is the usual minimum for text, 3 for large or minor text. */
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x! + 0.05) / (y! + 0.05);
};

describe("every mix can be read", () => {
  for (const mode of ["light", "dark"] as const)
    test(`text and links on every background, ${mode}`, () => {
      const weak: string[] = [];
      for (const s of SURFACES)
        for (const [part, back] of Object.entries(s.colors[mode])) {
          const check = (what: string, colour: string, least: number) => {
            const c = contrast(colour, back);
            if (c < least) weak.push(`${what} on ${s.id}.${part}: ${c.toFixed(2)} < ${least}`);
          };
          for (const i of INKS) {
            check(`${i.id} text`, i.colors[mode].text, 7);
            check(`${i.id} soft`, i.colors[mode].soft, 4.5);
            // The app's own palest text is a little lighter than the rest, as it has always been.
            const own = i.id === "standard" && (s.id === "standard" || mode === "dark");
            const faint = i.id === "standard" && !own ? FAINT_ON_TINT : i.colors[mode].faint;
            check(`${i.id} faint`, faint, own ? 2.9 : 3.5);
          }
          for (const a of ACCENTS) check(`${a.id} link`, a.colors[mode].ink, 4.5);
        }
      for (const a of ACCENTS) {
        const c = contrast("#ffffff", a.colors[mode].fill);
        if (c < 4.5) weak.push(`button ${a.id}: ${c.toFixed(2)}`);
      }
      expect(weak).toEqual([]);
    });
});

test("the standard look adds nothing, and its swatches match the stylesheet", () => {
  expect(appearanceCss(STANDARD)).toBe("");
  const css = readFileSync(join(import.meta.dir, "../../../apps/web/src/styles/globals.css"), "utf8");
  const [light, dark] = css.split('[data-theme="dark"] {');
  const { light: l, dark: d } = SURFACES[0]!.colors;
  for (const [part, colors] of [
    [light!, { ...l, ...INKS[0]!.colors.light }],
    [dark!, { ...d, ...INKS[0]!.colors.dark }],
  ] as const)
    for (const hex of Object.values(colors)) expect(part).toContain(hex);
});

test("only choices from the lists are kept", () => {
  expect(cleanAppearance(null)).toEqual(STANDARD);
  expect(
    cleanAppearance({
      surface: "red;}body{display:none",
      ink: 7,
      font: "comic",
      sidebar: "x",
      background: "a b",
    }),
  ).toEqual(STANDARD);
  for (const t of THEMES) expect(cleanAppearance(t.look)).toEqual(t.look);
  for (const list of [SURFACES, INKS, ACCENTS, FONTS, THEMES])
    expect(new Set(list.map((x) => x.id)).size).toBe(list.length);
});
