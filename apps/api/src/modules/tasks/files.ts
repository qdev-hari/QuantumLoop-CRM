// Task attachments on disk (app.py L4358-4560, SPEC 12.5 "File storage"). Files live in readable
// folders, task_files/Project/[Parent task]/Task/name.ext, so the folder can be browsed on the server.
// work_task_files.stored_name is the path relative to task_files/ with "/" separators.
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../../db/client";
import { projects, workTaskFiles, workTasks } from "../../db/schema";
import { storage } from "../../lib/storage";
import { extensionOf, folderName, stemOf, taskFolder } from "./logic";

export const FILE_ROOT = "task_files";
export const fileKey = (stored: string) => `${FILE_ROOT}/${stored}`;

const parent = alias(workTasks, "parent_task");

/** Where a task's attachments live, relative to task_files/. */
export async function folderForTask(taskId: number): Promise<string | null> {
  const [row] = await db
    .select({
      id: workTasks.id,
      title: workTasks.title,
      parentId: workTasks.parentId,
      parentTitle: parent.title,
      projectName: projects.name,
    })
    .from(workTasks)
    .leftJoin(parent, eq(parent.id, workTasks.parentId))
    .leftJoin(projects, eq(projects.id, workTasks.projectId))
    .where(eq(workTasks.id, taskId));
  return row ? taskFolder(row) : null;
}

function safeExists(stored: string) {
  try {
    return storage.exists(fileKey(stored));
  } catch {
    return true; // a name that would leave the folder is never free
  }
}

/** A stored name in the folder that no other attachment, and no file on disk, already has. */
export async function freeStoredName(
  folder: string,
  originalName: string,
  extension: string,
  ownId: number | null = null,
  reserved: ReadonlySet<string> = new Set(),
) {
  const stem = folderName(stemOf(originalName), "file", 60);
  for (let count = 1; count < 1000; count += 1) {
    const stored = `${folder}/${stem}${count === 1 ? "" : ` (${count})`}${extension}`;
    if (reserved.has(stored.toLowerCase())) continue;
    const taken = await db
      .select({ id: workTaskFiles.id })
      .from(workTaskFiles)
      .where(
        and(
          sql`lower(${workTaskFiles.storedName}) = lower(${stored})`,
          ownId === null ? undefined : ne(workTaskFiles.id, ownId),
        ),
      )
      .limit(1);
    if (!taken.length && !safeExists(stored)) return stored;
  }
  return `${folder}/${crypto.randomUUID().replace(/-/g, "")}${extension}`;
}

/**
 * Move attachments into their task's current folder: after a rename, a move to another project, or
 * an upgrade from flat file names. Safe to repeat; a file that cannot be moved stays where it is.
 * With no ids, every attachment is checked.
 */
export async function fileTaskFiles(taskIds?: readonly number[]) {
  if (taskIds && !taskIds.length) return;
  const rows = await db
    .select({
      fileId: workTaskFiles.id,
      originalName: workTaskFiles.originalName,
      storedName: workTaskFiles.storedName,
      id: workTasks.id,
      title: workTasks.title,
      parentId: workTasks.parentId,
      parentTitle: parent.title,
      projectName: projects.name,
    })
    .from(workTaskFiles)
    .innerJoin(workTasks, eq(workTasks.id, workTaskFiles.taskId))
    .leftJoin(parent, eq(parent.id, workTasks.parentId))
    .leftJoin(projects, eq(projects.id, workTasks.projectId))
    .where(taskIds ? inArray(workTasks.id, [...taskIds]) : undefined)
    .orderBy(workTaskFiles.id);
  for (const row of rows) {
    const folder = taskFolder(row);
    const slash = row.storedName.lastIndexOf("/");
    if ((slash >= 0 ? row.storedName.slice(0, slash) : "") === folder) continue;
    try {
      if (!storage.exists(fileKey(row.storedName))) continue;
    } catch {
      continue;
    }
    const stored = await freeStoredName(folder, row.originalName, extensionOf(row.storedName), row.fileId);
    try {
      await storage.move(fileKey(row.storedName), fileKey(stored));
    } catch {
      continue;
    }
    // The row must not point at the old place once the file has moved.
    await db.update(workTaskFiles).set({ storedName: stored }).where(eq(workTaskFiles.id, row.fileId));
    await storage.pruneEmpty(fileKey(row.storedName), FILE_ROOT);
  }
}

/** Re-file every attachment of a project's tasks and subtasks (called after a project rename). */
export async function refileProjectTaskFiles(projectId: number): Promise<void> {
  const ids = await db.select({ id: workTasks.id }).from(workTasks).where(eq(workTasks.projectId, projectId));
  await fileTaskFiles(ids.map((r) => r.id));
}

/** Delete stored attachment files and the folders they leave empty. Missing files are ignored. */
export async function removeTaskFiles(storedNames: readonly string[]) {
  for (const name of storedNames) {
    try {
      await storage.delete(fileKey(name));
      await storage.pruneEmpty(fileKey(name), FILE_ROOT);
    } catch {
      // a name outside the folder: nothing to delete
    }
  }
}
