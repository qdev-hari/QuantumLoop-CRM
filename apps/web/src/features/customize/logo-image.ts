// Any picture a company picks becomes a small PNG here, in the browser. An SVG is drawn too, never
// uploaded: it can carry scripts, and the PDF reports cannot use one.
type Box = { width: number; height: number };
export const LOGO_BOX: Box = { width: 600, height: 240 };
export const ICON_BOX: Box = { width: 256, height: 256 };
export const PICTURE_TYPES = "image/png,image/jpeg,image/webp,image/svg+xml,.svg";

const isSvg = (file: File) => file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
export const isPicture = (file: File) => file.type.startsWith("image/") || isSvg(file);

const PX: Record<string, number> = { "": 1, px: 1, pt: 4 / 3, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96 };
function pixels(length: string | null) {
  const [, number, unit] = /^\s*([\d.]+(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(length ?? "") ?? [];
  return Number(number) * (PX[(unit ?? "").toLowerCase()] ?? Number.NaN);
}

/**
 * The same SVG with its size set to fill the box. Files often give no size, or an icon's, and
 * browsers disagree on what to draw then; a drawing can grow without blurring.
 */
export function sizeSvg(text: string, box: Box) {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const svg = doc.documentElement as unknown as SVGSVGElement;
  if (svg.localName !== "svg" || doc.querySelector("parsererror"))
    throw new Error("That SVG file could not be read.");
  const view = (svg.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number);
  let [, , w = 0, h = 0] = view;
  if (view.length !== 4 || !view.every(Number.isFinite) || !(w > 0 && h > 0)) {
    w = pixels(svg.getAttribute("width"));
    h = pixels(svg.getAttribute("height"));
    if (!(w > 0 && h > 0)) throw new Error("That SVG has no size. Export it again with a width and height.");
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
  }
  const scale = Math.min(box.width / w, box.height / h);
  const width = Math.max(1, Math.round(w * scale));
  const height = Math.max(1, Math.round(h * scale));
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  // A style on the drawing itself would win over the two above.
  for (const p of ["width", "height", "max-width", "max-height"]) svg.style.removeProperty(p);
  return { text: new XMLSerializer().serializeToString(doc), width, height };
}

/** Shrink a picture to a small PNG, keeping see-through parts. */
export async function picturePng(file: File, box: Box): Promise<Blob> {
  const canvas = document.createElement("canvas");
  const draw = (picture: CanvasImageSource, width: number, height: number) => {
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")!.drawImage(picture, 0, 0, width, height);
  };
  if (isSvg(file)) {
    // createImageBitmap cannot read an SVG. Inside an <img> its scripts and links do nothing.
    const { text, width, height } = sizeSvg(await file.text(), box);
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
    await img.decode().catch(() => {
      throw new Error("That SVG file could not be read.");
    });
    draw(img, width, height);
  } else {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, box.width / bitmap.width, box.height / bitmap.height);
    draw(
      bitmap,
      Math.max(1, Math.round(bitmap.width * scale)),
      Math.max(1, Math.round(bitmap.height * scale)),
    );
    bitmap.close();
  }
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("The picture could not be prepared."))),
      "image/png",
    ),
  );
}
