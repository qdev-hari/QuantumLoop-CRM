import type { Grants, ModuleKey } from "@crm/shared/access";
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
  /** Whose records each module shows them, and what they may do for whom. */
  grants: Grants;
  /** Can be given cases: a role of theirs works cases of its own or manages them (D2). */
  worksCases: boolean;
  /** Their own branch first, then others they look after. Empty when the company has no branches. */
  branchIds: number[];
  mustChangePassword: boolean;
  /** Set on a support visit: the super admin looking in through this person's account, view only. */
  support: string | null;
  /** When such a visit ends. */
  supportUntil: string | null;
};

/** Enough about a person to decide what they see. */
export type Viewer = Pick<CurrentUser, "id" | "role" | "grants" | "branchIds"> &
  Partial<Pick<CurrentUser, "worksCases">>;

export type AppEnv = {
  Variables: {
    user: CurrentUser;
    sessionId: string;
    remoteAddr: string;
  };
};

/** A router whose handlers can read c.get("user"). Mount behind requireAuth. */
export const router = () => new Hono<AppEnv>();
