import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { AuthCard } from "@/components/layout/auth-card";
import { PasswordForm } from "@/features/profile/password-form";
import { meQuery } from "@/lib/auth";

/** After signing in with a temporary password: nothing else opens until they choose their own. */
export const Route = createFileRoute("/choose-password")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me.user) throw redirect({ to: "/login" });
    if (!me.user.mustChangePassword) throw redirect({ to: "/" });
  },
  component: ChoosePassword,
});

function ChoosePassword() {
  const { data } = useSuspenseQuery(meQuery);
  const qc = useQueryClient();
  const navigate = useNavigate();
  return (
    <AuthCard
      title="Choose a password"
      subtitle="The one you were given was temporary. Choose one only you know."
      brand={data.company.logo ? undefined : data.company.name}
      logoUrl={data.company.logoUrl}
    >
      <PasswordForm
        currentLabel="Temporary password"
        submitLabel="Save and continue"
        onDone={async () => {
          await qc.refetchQueries({ queryKey: ["me"] });
          navigate({ to: "/" });
        }}
      />
    </AuthCard>
  );
}
