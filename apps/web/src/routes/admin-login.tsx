import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, notFound, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { AuthCard, AuthNote } from "@/components/layout/auth-card";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { api, call, errorMessage } from "@/lib/api";
import { meQuery } from "@/lib/auth";

export const Route = createFileRoute("/admin-login")({
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (!me.recoveryEnabled) throw notFound();
  },
  component: AdminLogin,
});

function AdminLogin() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const qc = useQueryClient();
  const navigate = useNavigate();
  const login = useMutation({
    mutationFn: () => call(api.auth["recovery-login"].$post({ json: { username, password } })),
    meta: { silent: true },
    onSuccess: async (r) => {
      toast.success(r.message);
      await qc.invalidateQueries({ queryKey: ["me"] });
      navigate({ to: "/users" });
    },
  });
  return (
    <AuthCard
      title="Manual admin login"
      subtitle="Manager recovery access for assigning Google emails to existing CRM users."
    >
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          login.mutate();
        }}
      >
        <Field label="Admin username" required>
          {(p) => (
            <Input
              {...p}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              placeholder="Admin username"
              autoFocus
              required
            />
          )}
        </Field>
        <Field label="Admin password" required error={login.isError ? errorMessage(login.error) : null}>
          {(p) => (
            <Input
              {...p}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              placeholder="Enter your password"
              required
            />
          )}
        </Field>
        <Button type="submit" size="lg" className="mt-2 h-11 w-full" loading={login.isPending}>
          Log in as administrator
        </Button>
      </form>
      <Link to="/login" className="mt-4 inline-block text-[13px] font-bold text-accent hover:underline">
        ← Return to Google login
      </Link>
      <AuthNote>
        This route accepts manager accounts only and locks for 15 minutes after five failed attempts.
      </AuthNote>
    </AuthCard>
  );
}
