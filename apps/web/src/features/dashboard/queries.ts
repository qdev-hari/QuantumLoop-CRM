import { queryOptions } from "@tanstack/react-query";
import { api, call } from "@/lib/api";

const fetchDashboard = () => call(api.dashboard.$get());

export const dashboardQuery = queryOptions({ queryKey: ["dashboard"], queryFn: fetchDashboard });

export type Dashboard = Awaited<ReturnType<typeof fetchDashboard>>;
