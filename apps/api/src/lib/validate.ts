import { isIsoDate } from "@crm/shared/time";
import { zValidator } from "@hono/zod-validator";
import type { ValidationTargets } from "hono";
import { z } from "zod";
import { AppError } from "./errors";

/** Zod validation that reports failures in the app's single error shape. */
export function v<T extends z.ZodType, Target extends keyof ValidationTargets>(target: Target, schema: T) {
  return zValidator(target, schema, (result) => {
    if (!result.success) {
      const fields: Record<string, string> = {};
      for (const issue of result.error.issues) {
        const key = issue.path.join(".") || "_";
        if (!fields[key]) fields[key] = issue.message;
      }
      const first = Object.values(fields)[0] ?? "Invalid input.";
      throw new AppError(400, first, fields);
    }
  });
}

/** Trimmed string; empty becomes "". */
export const str = (max = 10_000) =>
  z
    .string()
    .nullish()
    .transform((s) => (s ?? "").trim())
    .pipe(z.string().max(max, `Must be at most ${max} characters.`));

/** Trimmed string that must not be empty. */
export const required = (label: string, max = 10_000) =>
  z
    .string()
    .nullish()
    .transform((s) => (s ?? "").trim())
    .pipe(z.string().min(1, `${label} is required.`).max(max, `${label} must be at most ${max} characters.`));

/** A value from a fixed list, or "" when blank. */
export const optionOrBlank = <T extends readonly [string, ...string[]]>(list: T, label: string) =>
  z
    .string()
    .nullish()
    .transform((s) => (s ?? "").trim())
    .refine((s) => s === "" || (list as readonly string[]).includes(s), `Choose a valid ${label}.`);

/** Optional positive integer id: "", null and undefined become null. */
export const optId = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((v, ctx) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) {
      ctx.addIssue({ code: "custom", message: "Invalid id." });
      return z.NEVER;
    }
    return n;
  });

export const idParam = z.object({ id: z.coerce.number().int().positive() });

/** A real calendar day, YYYY-MM-DD: 2026-02-31 is not one. */
export const isoDay = z.string().refine(isIsoDate, "Choose a day.");

/** YYYY-MM-DD or blank (null). */
export const optDate = z
  .string()
  .nullish()
  .transform((s) => (s ?? "").trim() || null)
  .refine((s) => s === null || isIsoDate(s), "Enter a valid date.");

export const optNumber = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((v, ctx) => {
    if (v === null || v === undefined || (typeof v === "string" && v.trim() === "")) return null;
    const n = Number(v);
    if (!Number.isFinite(n)) {
      ctx.addIssue({ code: "custom", message: "Must be a number." });
      return z.NEVER;
    }
    return n;
  });

export function isEmail(value: string) {
  return value.includes("@") && !value.startsWith("@") && !value.endsWith("@");
}
