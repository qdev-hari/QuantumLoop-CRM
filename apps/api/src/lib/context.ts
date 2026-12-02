import type { ModuleKey } from "@crm/shared/access";
import type { Role } from "@crm/shared/enums";
import { Hono } from "hono";

export type CurrentUser = {
  id: number;
  name: string;
  /** The highest data-access level among their roles. */
  role: Role;
  email: string | null;
  /** Modules their roles switch on. */
  modules: ModuleKey[];
  roleNames: string[];
};

export type AppEnv = {
  Variables: {
    user: CurrentUser;
    sessionId: string;
    remoteAddr: string;
  };
};

/** A router whose handlers can read c.get("user"). Mount behind requireAuth. */
export const router = () => new Hono<AppEnv>();
