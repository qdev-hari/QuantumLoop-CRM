import { expect, test } from "vitest";
import { ICON_BOX, isPicture, LOGO_BOX, sizeSvg } from "./logo-image";

const svg = (attrs: string) => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}><path d="M0 0h1"/></svg>`;
const size = (attrs: string, box = LOGO_BOX) => {
  const { width, height } = sizeSvg(svg(attrs), box);
  return [width, height];
};

test("an SVG fills the logo box in its own shape", () => {
  expect(size('viewBox="0 0 24 24"')).toEqual([240, 240]);
  expect(size('viewBox="0,0,1000,100" width="100%"')).toEqual([600, 60]);
  expect(size('width="50" height="20"')).toEqual([600, 240]);
  expect(size('viewBox="0 0 24 12"', ICON_BOX)).toEqual([256, 128]);
});

test("an SVG without a viewBox gets one, so it grows instead of being cut", () => {
  expect(sizeSvg(svg('width="1in" height="48px"'), LOGO_BOX).text).toContain('viewBox="0 0 96 48"');
});

test("a size in the drawing's own style does not win", () => {
  expect(sizeSvg(svg('viewBox="0 0 2 1" style="width:10px;color:red"'), LOGO_BOX).text).not.toContain("10px");
});

test("files that are not usable drawings are refused", () => {
  expect(() => sizeSvg("<svg", LOGO_BOX)).toThrow("could not be read");
  expect(() => sizeSvg("<html/>", LOGO_BOX)).toThrow("could not be read");
  expect(() => sizeSvg(svg(""), LOGO_BOX)).toThrow("no size");
});

test("an SVG is a picture even when the computer does not know its type", () => {
  expect(isPicture(new File([""], "Logo.SVG"))).toBe(true);
  expect(isPicture(new File([""], "notes.txt", { type: "text/plain" }))).toBe(false);
});
