import type { Role } from "@crm/shared/enums";
import { Hono } from "hono";

export type CurrentUser = {
  id: number;
  name: string;
  role: Role;
  email: string | null;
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
