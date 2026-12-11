import { describe, expect, it } from "vitest";
import { fileType, sortFiles } from "./queries";

const file = (id: number, name: string, size: number, sentAt: string) => ({ id, name, size, sentAt });
const files = [
  file(1, "notes.txt", 500, "2026-11-01T10:00:00.000Z"),
  file(2, "Budget.XLSX", 9000, "2026-11-03T10:00:00.000Z"),
  file(3, "photo.png", 120, "2026-11-02T10:00:00.000Z"),
  file(4, "agenda.pdf", 9000, "2026-11-04T10:00:00.000Z"),
  file(5, "README", 40, "2026-11-04T10:00:00.000Z"),
];
const names = (list: Array<{ name: string }>) => list.map((f) => f.name);

describe("fileType", () => {
  it("is the extension in capitals, or File without one", () => {
    expect(fileType("report.final.pdf")).toBe("PDF");
    expect(fileType("Budget.XLSX")).toBe("XLSX");
    expect(fileType("README")).toBe("File");
    expect(fileType(".env")).toBe("File");
    expect(fileType("odd.na me")).toBe("File");
  });
});

describe("sortFiles", () => {
  it("by date, newest or oldest first", () => {
    expect(names(sortFiles(files, "date", "desc"))).toEqual([
      "README",
      "agenda.pdf",
      "Budget.XLSX",
      "photo.png",
      "notes.txt",
    ]);
    expect(names(sortFiles(files, "date", "asc"))).toEqual([
      "notes.txt",
      "photo.png",
      "Budget.XLSX",
      "agenda.pdf",
      "README",
    ]);
  });

  it("by size, with equal sizes newest first", () => {
    expect(names(sortFiles(files, "size", "desc"))).toEqual([
      "agenda.pdf",
      "Budget.XLSX",
      "notes.txt",
      "photo.png",
      "README",
    ]);
    expect(names(sortFiles(files, "size", "asc"))).toEqual([
      "README",
      "photo.png",
      "notes.txt",
      "agenda.pdf",
      "Budget.XLSX",
    ]);
  });

  it("by type, then by name", () => {
    const more = [...files, file(6, "Alpha.pdf", 1, "2026-11-05T10:00:00.000Z")];
    expect(names(sortFiles(more, "type", "asc"))).toEqual([
      "README",
      "agenda.pdf",
      "Alpha.pdf",
      "photo.png",
      "notes.txt",
      "Budget.XLSX",
    ]);
    expect(names(sortFiles(more, "type", "desc"))[0]).toBe("Budget.XLSX");
  });

  it("does not change the list it is given", () => {
    const before = names(files);
    sortFiles(files, "size", "asc");
    expect(names(files)).toEqual(before);
  });
});
