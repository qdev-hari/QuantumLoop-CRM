// How a company sets up its own CRM: record names, fields, lists and stages, and its name, logo,
// icon and modules. Everyone signed in reads the setup (the screens are drawn from it); managers change it.
import { MODULES, type ModuleKey, withRequiredModules } from "@crm/shared/access";
import { RECORD_TYPES } from "@crm/shared/records";
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { managerOnly } from "../../auth/middleware";
import { db } from "../../db/client";
import { changesIn, logActivity } from "../../lib/audit";
import { type AppEnv, router } from "../../lib/context";
import { AppError, badRequest } from "../../lib/errors";
import { broadcast } from "../../lib/realtime";
import { storage } from "../../lib/storage";
import { required, v } from "../../lib/validate";
import { currentTenant } from "../../tenancy/context";
import { control, refreshTenants } from "../../tenancy/registry";
import { tenants } from "../../tenancy/schema";
import { configInput, loadConfig, saveConfig } from "./service";

const LOGO_MAX = 512 * 1024;
export const logoKey = (file: string) => `branding/${file}`;
export const pictureUrl = (file: string | null) => file && `/api/auth/logo/${file}`;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const typeParam = z.object({ type: z.enum(RECORD_TYPES) });

/** The company's own row in the control database. Nothing here can reach another company's. */
async function updateCompany(set: Partial<typeof tenants.$inferInsert>) {
  await control
    .update(tenants)
    .set({ ...set, updatedAt: new Date() })
    .where(eq(tenants.id, currentTenant().id));
  await refreshTenants();
  broadcast({ type: "invalidate", keys: ["me", "customize"] });
}

// ---- the logo and the icon ----
const PICTURES = { logo: "Logo", icon: "Icon" } as const;
type Picture = keyof typeof PICTURES;

const pictureLimit = bodyLimit({
  maxSize: LOGO_MAX + 16 * 1024,
  onError: () => {
    throw new AppError(413, "That picture is too large.");
  },
});

async function logPicture(c: Context<AppEnv>, which: Picture, what: "changed" | "removed") {
  const label = PICTURES[which];
  const message = `${label} ${what}`;
  await logActivity(db, c.get("user"), "Company Settings Changed", "company_settings", null, label, message);
  return c.json({ ok: true, message: `${message}.` });
}

/** The browser turns any picture into a small PNG; anything else is refused. */
async function savePicture(c: Context<AppEnv>, which: Picture) {
  const file = (await c.req.formData()).get(which);
  if (!(file instanceof File) || !file.size || file.size > LOGO_MAX) throw badRequest("Choose a picture.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!PNG.every((b, i) => bytes[i] === b)) throw badRequest("That file is not a picture this app can use.");
  const old = currentTenant()[which];
  const name = `${crypto.randomUUID()}.png`;
  await storage.put(logoKey(name), bytes);
  await updateCompany({ [which]: name });
  if (old) await storage.delete(logoKey(old));
  return logPicture(c, which, "changed");
}

async function removePicture(c: Context<AppEnv>, which: Picture) {
  const old = currentTenant()[which];
  if (!old) return c.json({ ok: true, message: `${PICTURES[which]} removed.` });
  await updateCompany({ [which]: null });
  await storage.delete(logoKey(old));
  return logPicture(c, which, "removed");
}

export const customizeRoutes = router()
  .get("/", async (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ lead: await loadConfig("lead"), case: await loadConfig("case") });
  })
  .put(
    "/records/:type",
    managerOnly,
    v("param", typeParam),
    v(
      "json",
      z.object({
        version: z.number().int().min(0),
        config: configInput,
        /** Where the records of each removed stage go. */
        moves: z.record(z.string(), z.string()).default({}),
        /** Removed fields whose values may be erased. */
        erase: z.array(z.string()).max(200).default([]),
      }),
    ),
    async (c) => {
      const saved = await saveConfig(c.get("user"), c.req.valid("param").type, c.req.valid("json"));
      return c.json({ ...saved, message: "Saved. Everyone sees it now." });
    },
  )

  // ---- the company itself ----
  .get("/company", managerOnly, async (c) => {
    const t = currentTenant();
    return c.json({
      name: t.name,
      logoUrl: pictureUrl(t.logo),
      iconUrl: pictureUrl(t.icon),
      // What the plan allows, and whether the company uses it.
      modules: MODULES.filter((m) => t.planModules.includes(m.key)).map((m) => ({
        key: m.key,
        label: m.label,
        group: m.group,
        on: t.modules.includes(m.key),
      })),
    });
  })
  .put(
    "/company",
    managerOnly,
    v("json", z.object({ name: required("The company name", 80), modules: z.array(z.string()).max(50) })),
    async (c) => {
      const t = currentTenant();
      const { name, modules } = c.req.valid("json");
      const on = t.planModules.filter((m) => modules.includes(m));
      if (!on.length) throw badRequest("Keep at least one module on.");
      const needed = withRequiredModules(on).filter((m) => !on.includes(m));
      if (needed.length) {
        const labels = needed.map((m) => MODULES.find((x) => x.key === m)!.label).join(" and ");
        throw badRequest(`${labels} must stay on: another module you use needs it.`);
      }
      const label = (list: ModuleKey[]) =>
        MODULES.filter((m) => list.includes(m.key))
          .map((m) => m.label)
          .join(", ");
      const changes = changesIn({ name: t.name, modules: label(t.modules) }, { name, modules: label(on) });
      if (changes) {
        await updateCompany({ displayName: name, modulesOff: t.planModules.filter((m) => !on.includes(m)) });
        await logActivity(
          db,
          c.get("user"),
          "Company Settings Changed",
          "company_settings",
          null,
          name,
          "",
          changes,
        );
      }
      return c.json({ ok: true, message: "Saved." });
    },
  )
  .post("/logo", managerOnly, pictureLimit, (c) => savePicture(c, "logo"))
  .delete("/logo", managerOnly, (c) => removePicture(c, "logo"))
  .post("/icon", managerOnly, pictureLimit, (c) => savePicture(c, "icon"))
  .delete("/icon", managerOnly, (c) => removePicture(c, "icon"));
