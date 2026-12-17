// Uploading and opening files on leads and cases (mounted at /api/files).
import { TASK_FILE_MAX_BYTES, TASK_FILE_TYPES } from "@crm/shared/enums";
import { RECORD_INFO, RECORD_TYPES, type RecordType } from "@crm/shared/records";
import { and, eq } from "drizzle-orm";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { db } from "../../db/client";
import { recordFiles } from "../../db/schema";
import { type CurrentUser, router } from "../../lib/context";
import { AppError, badRequest, forbidden, notFound } from "../../lib/errors";
import { attachment } from "../../lib/pdf";
import { storage } from "../../lib/storage";
import { idParam, v } from "../../lib/validate";
import { visibleCase } from "../cases/policy";
import { getVisibleLead } from "../leads/service";
import { loadVisibleProject } from "../projects/service";
import { extensionOf, TASK_FILE_KINDS } from "../tasks/logic";
import { getVisibleTask } from "../tasks/service";
import { recordFileKey } from "./service";

/** Throws "not found" unless they can see the record. */
const SEE: Record<RecordType, (me: CurrentUser, id: number) => Promise<unknown>> = {
  lead: (me, id) => getVisibleLead(db, me, id),
  case: (me, id) => visibleCase(db, me, id),
  task: (me, id) => getVisibleTask(db, me, id),
  project: (me, id) => loadVisibleProject(me, id),
  // Companies are shared by everyone who has the module.
  company: async () => {},
};

export const filesRoutes = router()
  .post(
    "/:type",
    v("param", z.object({ type: z.enum(RECORD_TYPES) })),
    bodyLimit({
      maxSize: TASK_FILE_MAX_BYTES + 64 * 1024,
      onError: () => {
        throw new AppError(413, "That file is larger than 10 MB.");
      },
    }),
    async (c) => {
      const me = c.get("user");
      const { type } = c.req.valid("param");
      if (!me.modules.includes(RECORD_INFO[type].module)) throw forbidden();
      const file = (await c.req.formData()).get("file");
      if (!(file instanceof File) || !file.size) throw badRequest("Choose a file.");
      if (file.size > TASK_FILE_MAX_BYTES) throw badRequest("That file is larger than 10 MB.");
      const ext = extensionOf(file.name);
      if (!(TASK_FILE_TYPES as readonly string[]).includes(ext.slice(1)))
        throw badRequest("Use a picture, PDF, Word, Excel, PowerPoint, CSV or text file.");
      const storedName = `${crypto.randomUUID()}${ext}`;
      await storage.put(recordFileKey(storedName), await file.arrayBuffer());
      const [row] = await db
        .insert(recordFiles)
        .values({ type, storedName, name: file.name.slice(0, 200), size: file.size, uploadedBy: me.id })
        .returning({ id: recordFiles.id, name: recordFiles.name });
      return c.json({ file: row! });
    },
  )
  .get("/:id", v("param", idParam), async (c) => {
    const me = c.get("user");
    const [row] = await db
      .select()
      .from(recordFiles)
      .where(and(eq(recordFiles.id, c.req.valid("param").id)));
    const type = RECORD_TYPES.find((t) => t === row?.type);
    if (!row || !type || !me.modules.includes(RECORD_INFO[type].module)) throw notFound("File not found.");
    if (row.recordId) await SEE[type](me, row.recordId);
    else if (row.uploadedBy !== me.id) throw notFound("File not found.");
    if (!storage.exists(recordFileKey(row.storedName))) throw notFound("File not found.");
    const [mime, kind] = TASK_FILE_KINDS[extensionOf(row.storedName)] ?? ["application/octet-stream", "File"];
    // Only pictures and PDFs open in the browser; everything else downloads.
    const inline = kind === "Image" || kind === "PDF";
    return new Response(storage.file(recordFileKey(row.storedName)), {
      headers: {
        "Content-Type": mime,
        "Content-Disposition": attachment(row.name, inline),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  });
