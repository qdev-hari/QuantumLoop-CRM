// Files on leads and cases: a field of type File, or an attachment. A file is uploaded on its own first and
// tied to its record when the record is saved. Until then only its uploader can open it. It goes when its
// record does, or the field it was uploaded into.
import {
  type CustomValues,
  type FileValue,
  RECORD_TYPES,
  type RecordConfig,
  type RecordType,
} from "@crm/shared/records";
import { and, eq, inArray, isNotNull, isNull, lt, notInArray, sql } from "drizzle-orm";
import { db, type Tx } from "../../db/client";
import { cases, companies, leads, projects, recordFiles, workTasks } from "../../db/schema";
import { registerJob } from "../../jobs";
import type { CurrentUser } from "../../lib/context";
import { badRequest } from "../../lib/errors";
import { storage } from "../../lib/storage";
import { afterCommit } from "../../lib/tx";

export type FileRow = typeof recordFiles.$inferSelect;
export const recordFileKey = (stored: string) => `record_files/${stored}`;

/** A file this person has just uploaded and not used yet. */
async function ownUpload(tx: Tx, me: Pick<CurrentUser, "id">, type: RecordType, id: number) {
  const [row] = await tx
    .select()
    .from(recordFiles)
    .where(
      and(
        eq(recordFiles.id, id),
        eq(recordFiles.type, type),
        isNull(recordFiles.recordId),
        eq(recordFiles.uploadedBy, me.id),
      ),
    );
  return row;
}

/** For a File field: the value to store, with the file's real name. Null when it is not theirs to use. */
export async function fileValue(tx: Tx, me: Pick<CurrentUser, "id">, type: RecordType, id: number) {
  const row = await ownUpload(tx, me, type, id);
  return row ? ({ id: row.id, name: row.name } satisfies FileValue) : null;
}

/** After saving a record: tie its File fields to it, and let go of files it no longer uses. */
export async function tieFiles(
  tx: Tx,
  type: RecordType,
  recordId: number,
  config: RecordConfig,
  custom: CustomValues,
) {
  const keep: number[] = [];
  for (const f of config.fields) {
    const value = custom[f.key] as FileValue | undefined;
    if (f.type !== "file" || !value) continue;
    keep.push(value.id);
    await tx
      .update(recordFiles)
      .set({ recordId, field: f.key })
      .where(and(eq(recordFiles.id, value.id), eq(recordFiles.type, type)));
  }
  await tx
    .update(recordFiles)
    .set({ recordId: null, field: null, uploadedBy: null })
    .where(
      and(
        eq(recordFiles.type, type),
        eq(recordFiles.recordId, recordId),
        isNotNull(recordFiles.field),
        keep.length ? notInArray(recordFiles.id, keep) : undefined,
      ),
    );
}

/** Use an upload as an attachment. */
export async function claimUpload(tx: Tx, me: CurrentUser, type: RecordType, id: number, recordId: number) {
  const row = await ownUpload(tx, me, type, id);
  if (!row) throw badRequest("Upload the file again.");
  await tx.update(recordFiles).set({ recordId }).where(eq(recordFiles.id, id));
  return row;
}

export async function dropFile(tx: Tx, row: FileRow) {
  await tx.delete(recordFiles).where(eq(recordFiles.id, row.id));
  afterCommit(() => void storage.delete(recordFileKey(row.storedName)));
}

/** Take files out of the database now, and off the disk once that is saved. */
async function drop(tx: Tx, rows: FileRow[]) {
  if (!rows.length) return;
  await tx.delete(recordFiles).where(
    inArray(
      recordFiles.id,
      rows.map((r) => r.id),
    ),
  );
  afterCommit(() => {
    for (const r of rows) void storage.delete(recordFileKey(r.storedName));
  });
}

/**
 * The files of records that are being deleted go with them. Nothing ties a file to its record in the
 * database (one table serves every kind of record), so whatever deletes a record calls this.
 */
export async function dropFilesOf(tx: Tx, type: RecordType, recordIds: number[]) {
  if (!recordIds.length) return;
  await drop(
    tx,
    await tx
      .select()
      .from(recordFiles)
      .where(and(eq(recordFiles.type, type), inArray(recordFiles.recordId, recordIds))),
  );
}

/** A File field was deleted from the setup: what was uploaded into it goes too, on every record. */
export async function dropFilesOfFields(tx: Tx, type: RecordType, fieldKeys: string[]) {
  if (!fieldKeys.length) return;
  await drop(
    tx,
    await tx
      .select()
      .from(recordFiles)
      .where(and(eq(recordFiles.type, type), inArray(recordFiles.field, fieldKeys))),
  );
}

/** Where each kind of record lives, to see whether one is still there. */
const HOMES = { lead: leads, case: cases, task: workTasks, project: projects, company: companies } as const;

/**
 * Files whose record is no longer there: the net under dropFilesOf, for records that went some other
 * way (a subtask with its task, something deleted before this existed, a delete added later).
 */
export async function clearOrphanedFiles() {
  let cleared = 0;
  for (const type of RECORD_TYPES) {
    const home = HOMES[type];
    const rows = await db
      .select()
      .from(recordFiles)
      .where(
        and(
          eq(recordFiles.type, type),
          isNotNull(recordFiles.recordId),
          sql`NOT EXISTS (SELECT 1 FROM ${home} home WHERE home.id = "record_files"."record_id")`,
        ),
      )
      .limit(500);
    if (!rows.length) continue;
    await db.delete(recordFiles).where(
      inArray(
        recordFiles.id,
        rows.map((r) => r.id),
      ),
    );
    for (const r of rows) await storage.delete(recordFileKey(r.storedName));
    cleared += rows.length;
  }
  return cleared;
}

/** Uploads never used, and files let go of, after a day. */
export async function clearUnusedFiles(now = new Date()) {
  const rows = await db
    .select()
    .from(recordFiles)
    .where(and(isNull(recordFiles.recordId), lt(recordFiles.createdAt, new Date(now.getTime() - 86_400_000))))
    .limit(500);
  if (!rows.length) return 0;
  await db.delete(recordFiles).where(
    inArray(
      recordFiles.id,
      rows.map((r) => r.id),
    ),
  );
  for (const r of rows) await storage.delete(recordFileKey(r.storedName));
  return rows.length;
}

registerJob({
  name: "unused-files",
  everyMinutes: 60,
  run: async () => {
    await clearUnusedFiles();
    await clearOrphanedFiles();
  },
});
