// What is recorded about an employee when they join, beyond how they sign in.

export const EMPLOYMENT_TYPES = [
  { value: "full_time", label: "Full-time" },
  { value: "contract", label: "Contract" },
  { value: "temporary", label: "Temporary" },
] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number]["value"];
export const EMPLOYMENT_KEYS = EMPLOYMENT_TYPES.map((t) => t.value) as EmploymentType[];
export const employmentLabel = (v: string | null | undefined) =>
  EMPLOYMENT_TYPES.find((t) => t.value === v)?.label ?? null;

/** Documents someone checked. Only that they were checked is kept: never a number or a copy. */
export const DOCUMENTS = [
  { value: "id_proof", label: "ID proof" },
  { value: "address_proof", label: "Address proof" },
  { value: "other", label: "Other" },
] as const;
export type DocumentKey = (typeof DOCUMENTS)[number]["value"];
export const DOCUMENT_KEYS = DOCUMENTS.map((d) => d.value) as DocumentKey[];

/** "ID proof, Address proof, Other: Driving licence". */
export function documentsLabel(checked: readonly string[], other: string | null | undefined) {
  return DOCUMENTS.filter((d) => checked.includes(d.value))
    .map((d) => (d.value === "other" && other ? `Other: ${other}` : d.label))
    .join(", ");
}

/** The lists a company keeps for its people, edited in Customise. */
export const STAFF_LIST_MAX = 100;
export const STAFF_NAME_MAX = 80;

/** One name per line, trimmed, without repeats (ignoring case) or empty lines. */
export function cleanList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const name = line.trim().replace(/\s+/g, " ").slice(0, STAFF_NAME_MAX);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push(name);
  }
  return out.slice(0, STAFF_LIST_MAX);
}
