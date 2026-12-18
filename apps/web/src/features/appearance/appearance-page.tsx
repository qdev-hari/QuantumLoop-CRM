// How the CRM looks. A manager chooses for the company; anyone else for themself, starting from the
// company's look.
import { STANDARD } from "@crm/shared/appearance";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, call, errorMessage } from "@/lib/api";
import { deviceStandard, useAppearance } from "@/lib/appearance";
import { isManager, meQuery, useCompany, useMe } from "@/lib/auth";
import { forgetTheme, pickedTheme, useTheme } from "@/lib/theme";
import { LookEditor, same, useSaveLook } from "./look-editor";

export function AppearancePage() {
  const qc = useQueryClient();
  const look = useAppearance();
  const me = useMe();
  const company = useCompany();
  const manager = isManager(me);
  useTheme(); // "Use company theme" depends on whether light or dark was picked here
  const save = useSaveLook(
    (next) =>
      next
        ? call(api.profiles.me.appearance.$put({ json: next }))
        : call(api.profiles.me.appearance.$delete()),
    (next) => {
      qc.setQueryData(meQuery.queryKey, (old) => {
        if (!old?.user) return old;
        if (isManager(old.user)) return { ...old, company: { ...old.company, look: next } };
        return { ...old, user: { ...old.user, appearance: next } };
      });
      return next ?? qc.getQueryData(meQuery.queryKey)?.company.look ?? deviceStandard();
    },
  );
  return (
    <LookEditor
      subtitle={
        manager
          ? "For the whole company. Everyone sees it, except people who have chosen their own."
          : "Only for you. It starts as your company's theme and changes nothing for anyone else."
      }
      save={save}
      onMode={(mode) => {
        if (manager)
          call(api.customize.mode.$put({ json: { mode } })).catch((err) => toast.error(errorMessage(err)));
      }}
      reset={{
        label: manager ? "Standard look" : "Use company theme",
        disabled: manager ? same(look, STANDARD) : !me.appearance && !pickedTheme(),
        run: () => {
          save(null);
          if (!manager) forgetTheme(company.mode);
        },
      }}
    />
  );
}
