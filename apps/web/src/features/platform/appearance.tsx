// How the super admin site looks, for this super admin only. No company is changed by it.
import { STANDARD } from "@crm/shared/appearance";
import { useQueryClient } from "@tanstack/react-query";
import { LookEditor, same, useSaveLook } from "@/features/appearance/look-editor";
import { call } from "@/lib/api";
import { useAppearance } from "@/lib/appearance";
import { adminMe, platform } from "./api";

export function AdminAppearance() {
  const qc = useQueryClient();
  const look = useAppearance();
  const save = useSaveLook(
    (next) => call(platform.account.appearance.$put({ json: { look: next } })),
    (next) => {
      qc.setQueryData(
        adminMe.queryKey,
        (old) => old && { ...old, admin: old.admin && { ...old.admin, appearance: next } },
      );
      return next ?? STANDARD;
    },
  );
  return (
    <LookEditor
      subtitle="Only for you, on this super admin site. It follows you to other devices and changes nothing in any company."
      save={save}
      reset={{ label: "Standard look", disabled: same(look, STANDARD), run: () => save(null) }}
    />
  );
}
