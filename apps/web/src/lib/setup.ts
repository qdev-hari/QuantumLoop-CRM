// How this company has set up its records. Loaded with the app shell, so screens can read it at once.
import { seesOthers } from "@crm/shared/access";
import {
  findField,
  findStage,
  optionLabel,
  RECORD_INFO,
  type RecordConfig,
  type RecordType,
  type StageDef,
} from "@crm/shared/records";
import { queryOptions, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { api, call } from "./api";
import { type Me, meQuery } from "./auth";

const fetchSetup = () => call(api.customize.$get());
export const setupQuery = queryOptions({
  queryKey: ["customize"],
  queryFn: fetchSetup,
  staleTime: 5 * 60_000,
});

export function useSetup(type: RecordType): RecordConfig {
  return useSuspenseQuery(setupQuery).data[type].config;
}
export const useLeadSetup = () => useSetup("lead");

/** What the company calls its records, in the cases sentences need. */
export function useNames(type: RecordType) {
  const { one, many } = useSetup(type).names;
  return { One: one, Many: many, one: one.toLowerCase(), many: many.toLowerCase() };
}
export const useLeadNames = () => useNames("lead");
/** For the menu. */
export const useMenuNames = () => ({
  leads: useNames("lead"),
  cases: useNames("case"),
  tasks: useNames("task"),
  projects: useNames("project"),
  companies: useNames("company"),
});

/** For small parts that may be drawn before the setup is there (badges): never starts a request. */
export function useStage(key: string, type: RecordType = "lead"): StageDef | undefined {
  const { data } = useQuery({ ...setupQuery, enabled: false });
  return data && findStage(data[type].config, key);
}

/** How one of the company's options reads, by the key a record keeps. */
export function useOption(type: RecordType, field: string) {
  const f = findField(useSetup(type), field);
  return (key: string | null | undefined) => (key ? optionLabel(f?.options ?? [], key) : "");
}

/** The signed-in person, for the rules about moving a record between stages. */
export function useMover(type: RecordType = "lead") {
  const me = useSuspenseQuery(meQuery).data.user as Me;
  return {
    manager: me.role === "manager",
    oversees: seesOthers(me.grants, RECORD_INFO[type].module),
  };
}
