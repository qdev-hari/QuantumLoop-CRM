import type { PlatformType } from "@crm/api/src/platform/routes";
import { queryOptions } from "@tanstack/react-query";
import { hc } from "hono/client";
import { call, send } from "@/lib/api";

/** The super admin site runs on its own address; a company's address never shows it. */
export const isAdminSite = window.location.hostname.startsWith("admin.");

export const platform = hc<PlatformType>("/api/platform", {
  init: { credentials: "same-origin" },
  fetch: send,
});

const fetchMe = () => call(platform.me.$get());
const fetchTenants = () => call(platform.tenants.$get());
const fetchAdmins = () => call(platform.admins.$get());
const fetchAudit = () => call(platform.audit.$get());

export const adminMe = queryOptions({ queryKey: ["platform", "me"], queryFn: fetchMe, staleTime: 60_000 });
export const tenantsQuery = queryOptions({ queryKey: ["platform", "tenants"], queryFn: fetchTenants });
export const adminsQuery = queryOptions({ queryKey: ["platform", "admins"], queryFn: fetchAdmins });
export const auditQuery = queryOptions({ queryKey: ["platform", "audit"], queryFn: fetchAudit });

export type Company = Awaited<ReturnType<typeof fetchTenants>>["tenants"][number];
