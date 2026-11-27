import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { AuthCard } from "@/components/layout/auth-card";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { api, call, errorMessage } from "@/lib/api";
import { meQuery } from "@/lib/auth";

export const Route = createFileRoute("/setup")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me.setupNeeded) throw redirect({ to: "/login" });
  },
  component: Setup,
});

function Setup() {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const qc = useQueryClient();
  const navigate = useNavigate();
  const save = useMutation({
    mutationFn: () => call(api.auth.setup.$post({ json: { name, email } })),
    meta: { silent: true },
    onSuccess: async (r) => {
      toast.success(r.message);
      await qc.invalidateQueries({ queryKey: ["me"] });
      navigate({ to: "/login" });
    },
  });
  return (
    <AuthCard
      title="Welcome"
      subtitle="No accounts exist yet. Authorize the first Customer Relations Manager using their Google account email."
    >
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Field label="Your name" required>
          {(p) => (
            <Input
              {...p}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
              placeholder="Full name"
              autoFocus
              required
            />
          )}
        </Field>
        <Field label="Google account email" required error={save.isError ? errorMessage(save.error) : null}>
          {(p) => (
            <Input
              {...p}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              placeholder="name@company.com"
              required
            />
          )}
        </Field>
        <Button type="submit" size="lg" className="mt-2 h-11 w-full" loading={save.isPending}>
          Authorize manager
        </Button>
      </form>
    </AuthCard>
  );
}
