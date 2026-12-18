// A workbook written while it is read. Rows are pulled from their source only as fast as whoever
// downloads the file takes them, so a table of any size costs a few hundred rows of memory. Text is
// kept in the cells themselves (no shared strings), which is what lets it be written in one pass.
import { Readable, finished as whenOver } from "node:stream";
import { ZipFile } from "yazl";

export type Cell = string | number | boolean | Date | null | undefined;
export type Sheet = {
  name: string;
  header: string[];
  /** Rows a batch at a time. Called once, when the sheet's turn comes. */
  rows: () => AsyncIterable<Cell[][]>;
};

/** Resolves when a stream has been read to its end; rejects when it fails or is cut short. */
export const finished = (stream: Readable) =>
  new Promise<void>((done, failed) => whenOver(stream, (err) => (err ? failed(err) : done())));

/** What a sheet holds, heading included. More rows go on into a sheet of their own. */
export const MAX_SHEET_ROWS = 1_048_576;
/** The most text one cell takes. Anything longer is cut, or the workbook would not open. */
export const MAX_CELL_TEXT = 32_767;

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const DOC_RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const BOLD = 1;
const DATE = 2;
const STYLES = `${XML}<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="22" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`;

// Characters XML cannot carry at all, and halves of a pair left on their own.
const UNWRITABLE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: these are exactly the ones to remove
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
export const xmlText = (s: string) => s.replace(UNWRITABLE, "").replace(/[&<>"]/g, (ch) => ESCAPES[ch]!);

/** 0 → "A", 26 → "AA". */
function columnName(index: number) {
  let out = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}

function cellXml(ref: string, value: Cell, style = 0) {
  if (value === null || value === undefined) return "";
  const s = style ? ` s="${style}"` : "";
  if (typeof value === "number" && Number.isFinite(value)) return `<c r="${ref}"${s}><v>${value}</v></c>`;
  if (typeof value === "boolean") return `<c r="${ref}"${s} t="b"><v>${value ? 1 : 0}</v></c>`;
  if (value instanceof Date && !Number.isNaN(value.getTime()))
    // Days since the last day of 1899, as spreadsheets count them.
    return `<c r="${ref}" s="${DATE}"><v>${value.getTime() / 86_400_000 + 25_569}</v></c>`;
  const text = xmlText(String(value).slice(0, MAX_CELL_TEXT));
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
}

/** At most 31 characters, none of the ones a sheet's name may not have, and never one already used. */
function sheetName(wanted: string, part: number, used: Set<string>) {
  const clean = wanted.replace(/[[\]:*?/\\]/g, "_") || "Sheet";
  for (let n = part; ; n += 1) {
    const tail = n > 1 ? ` (${n})` : "";
    const name = clean.slice(0, 31 - tail.length) + tail;
    if (!used.has(name.toLowerCase())) {
      used.add(name.toLowerCase());
      return name;
    }
  }
}

/**
 * The workbook as a stream of bytes. Destroying the stream stops the reading at once and lets go of
 * whatever the sheet in hand was reading from.
 */
export function workbookStream(sheets: Sheet[]): Readable {
  const zip = new ZipFile();
  const out = zip.outputStream as unknown as Readable;
  const names: string[] = [];
  const used = new Set<string>();
  let current: Readable | null = null;

  /** One sheet's XML: the heading, then rows until the source ends or the sheet is full. */
  async function* sheetXml(
    header: string[],
    source: AsyncIterator<Cell[][]>,
    left: { rows: Cell[][]; done: boolean },
  ) {
    const columns = header.map((_, i) => columnName(i));
    const line = (n: number, cells: Cell[], style = 0) =>
      `<row r="${n}">${cells.map((v, i) => cellXml(`${columns[i] ?? columnName(i)}${n}`, v, style)).join("")}</row>`;
    yield Buffer.from(`${XML}<worksheet xmlns="${MAIN}"><sheetData>${line(1, header, BOLD)}`);
    let n = 1;
    while (n < MAX_SHEET_ROWS) {
      if (!left.rows.length) {
        const next = await source.next();
        if (next.done) {
          left.done = true;
          break;
        }
        left.rows = next.value;
      }
      const batch = left.rows.splice(0, MAX_SHEET_ROWS - n);
      let xml = "";
      for (const row of batch) xml += line(++n, row);
      if (xml) yield Buffer.from(xml);
    }
    yield Buffer.from("</sheetData></worksheet>");
  }

  async function write() {
    for (const sheet of sheets) {
      const source = sheet.rows()[Symbol.asyncIterator]();
      const left = { rows: [] as Cell[][], done: false };
      try {
        for (let part = 1; !left.done; part += 1) {
          names.push(sheetName(sheet.name, part, used));
          current = Readable.from(sheetXml(sheet.header, source, left), { objectMode: false });
          zip.addReadStream(current, `xl/worksheets/sheet${names.length}.xml`);
          await finished(current);
          if (out.destroyed) throw new Error("The download was stopped.");
        }
      } finally {
        // Stopped part way: whatever it was reading from (a database cursor) must be let go of.
        if (!left.done) await source.return?.();
      }
    }
    const each = (fn: (name: string, i: number) => string) => names.map(fn).join("");
    zip.addBuffer(Buffer.from(STYLES), "xl/styles.xml");
    zip.addBuffer(
      Buffer.from(
        `${XML}<workbook xmlns="${MAIN}" xmlns:r="${DOC_RELS}"><sheets>${each(
          (name, i) => `<sheet name="${xmlText(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
        )}</sheets></workbook>`,
      ),
      "xl/workbook.xml",
    );
    zip.addBuffer(
      Buffer.from(
        `${XML}<Relationships xmlns="${RELS}">${each(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="${DOC_RELS}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
        )}<Relationship Id="rId${names.length + 1}" Type="${DOC_RELS}/styles" Target="styles.xml"/></Relationships>`,
      ),
      "xl/_rels/workbook.xml.rels",
    );
    zip.addBuffer(
      Buffer.from(
        `${XML}<Relationships xmlns="${RELS}"><Relationship Id="rId1" Type="${DOC_RELS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      ),
      "_rels/.rels",
    );
    zip.addBuffer(
      Buffer.from(
        `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${each(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
        )}</Types>`,
      ),
      "[Content_Types].xml",
    );
    zip.end();
  }

  const stop = (err: unknown) => out.destroy(err instanceof Error ? err : new Error(String(err)));
  zip.on("error", stop);
  // Whoever reads the workbook went away: stop reading rows for it.
  out.once("close", () => current?.destroy());
  write().catch(stop);
  return out;
}
