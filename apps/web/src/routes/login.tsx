import { useMutation, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import {
  AuthCard,
  AuthDivider,
  AuthError,
  AuthNote,
  LockIcon,
  ShieldCheckIcon,
} from "@/components/layout/auth-card";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { api, call, errorMessage } from "@/lib/api";
import { applyAppearance } from "@/lib/appearance";
import { meQuery } from "@/lib/auth";

function GoogleMark() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" width="21" height="21">
      <path
        fill="#4285F4"
        d="M21.6 12.23c0-.71-.06-1.4-.18-2.07H12v3.92h5.38a4.6 4.6 0 0 1-2 3.02v2.54h3.24c1.9-1.75 2.98-4.33 2.98-7.41z"
      />
      <path
        fill="#34A853"
        d="M12 22c2.7 0 4.97-.9 6.62-2.36l-3.24-2.54c-.9.6-2.05.96-3.38.96-2.61 0-4.82-1.76-5.61-4.13H3.04v2.62A10 10 0 0 0 12 22z"
      />
      <path
        fill="#FBBC05"
        d="M6.39 13.93A6.02 6.02 0 0 1 6.07 12c0-.67.12-1.32.32-1.93V7.45H3.04A10 10 0 0 0 2 12c0 1.61.39 3.14 1.04 4.55l3.35-2.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.94c1.47 0 2.79.51 3.83 1.5l2.87-2.88A9.63 9.63 0 0 0 12 2a10 10 0 0 0-8.96 5.45l3.35 2.62C7.18 7.7 9.39 5.94 12 5.94z"
      />
    </svg>
  );
}

export const Route = createFileRoute("/login")({
  validateSearch: z.object({ next: z.string().optional(), error: z.string().optional() }),
  beforeLoad: async ({ context, search }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me.setupNeeded) throw redirect({ to: "/setup" });
    if (me.user) throw redirect({ to: search.next?.startsWith("/") ? search.next : "/" });
  },
  component: Login,
});

function Login() {
  const { data } = useSuspenseQuery(meQuery);
  const { next, error } = Route.useSearch();
  const companyLook = data.company.look;
  useEffect(() => {
    if (companyLook) applyAppearance(companyLook);
  }, [companyLook]);
  const href = `/api/auth/google${next ? `?next=${encodeURIComponent(next)}` : ""}`;
  return (
    <AuthCard
      eyebrow="Secure CRM access"
      title="Welcome back"
      subtitle={
        data.passwordEnabled
          ? `Sign in to ${data.company.name}.`
          : `Sign in with the Google account approved by your ${data.company.name} manager.`
      }
      brand={data.company.logo ? undefined : data.company.name}
      logoUrl={data.company.logoUrl}
    >
      {error && <AuthError>{error}</AuthError>}
      {data.passwordEnabled && (
        <>
          <PasswordLogin next={next} />
          {data.googleEnabled && <AuthDivider>Or</AuthDivider>}
        </>
      )}
      {data.googleEnabled ? (
        <>
          <a
            href={href}
            className="group grid min-h-16 w-full grid-cols-[38px_minmax(0,1fr)_auto] items-center gap-3 rounded-control border border-control-line bg-white shadow-[0_1px_2px_rgb(22_35_58/0.1),0_2px_10px_rgb(22_35_58/0.1)] px-4 py-3 text-[#17191f] no-underline transition-[border-color,transform] duration-150 hover:border-[color-mix(in_srgb,var(--accent)_80%,var(--panel))] active:scale-[0.99] max-[520px]:min-h-[60px] max-[520px]:grid-cols-[36px_minmax(0,1fr)_auto]"
          >
            <span className="grid size-[38px] place-items-center rounded-control border border-transparent bg-white max-[520px]:size-9">
              <GoogleMark />
            </span>
            <span className="flex min-w-0 flex-col gap-0.5 text-left">
              <strong className="text-[14px] font-extrabold leading-[1.25]">Continue with Google</strong>
              <small className="text-[11.5px] font-bold leading-[1.3] text-[#6b7280]">
                Use your authorized work account
              </small>
            </span>
            <span
              aria-hidden
              className="text-[20px] leading-none text-[#8a909c] transition-transform duration-150 group-hover:translate-x-0.5"
            >
              →
            </span>
          </a>
          <AuthNote icon={<ShieldCheckIcon />}>
            You’ll stay signed in on this device until you log out.
          </AuthNote>
        </>
      ) : data.passwordEnabled ? null : (
        <p className="rounded-control border border-transparent bg-warning-soft px-3.5 py-3 text-[13px] font-semibold leading-[1.45] text-warning">
          Google login is waiting for the client ID and client secret to be configured.
        </p>
      )}
      {data.recoveryEnabled && (
        <>
          <AuthDivider>Manager access</AuthDivider>
          <p className="mb-3 text-[12.5px] leading-[1.5] text-soft">
            Need to authorize team emails or recover access?
          </p>
          <Button asChild variant="secondary" className="h-11 w-full gap-2 max-nav:h-11">
            <Link to="/admin-login">
              <LockIcon />
              Manual admin login
            </Link>
          </Button>
        </>
      )}
      {data.devLogin && <DevLogin next={next} />}
    </AuthCard>
  );
}

/** For people who were given a password instead of using Google. */
function PasswordLogin({ next }: { next?: string }) {
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const qc = useQueryClient();
  const navigate = useNavigate();
  const signIn = useMutation({
    mutationFn: () => call(api.auth["password-login"].$post({ json: { login, password } })),
    meta: { silent: true },
    onSuccess: async () => {
      await qc.refetchQueries({ queryKey: ["me"] });
      navigate({ to: next?.startsWith("/") && !next.startsWith("//") ? next : "/" });
    },
    onError: () => setPassword(""),
  });
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        signIn.mutate();
      }}
    >
      {signIn.isError && <AuthError>{errorMessage(signIn.error)}</AuthError>}
      <Field label="Employee ID, phone or email" required>
        {(p) => (
          <Input
            {...p}
            value={login}
            onChange={(e) => setLogin(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
          />
        )}
      </Field>
      <Field label="Password" hint="Forgotten it? Ask your manager for a new one." required>
        {(p) => (
          <Input
            {...p}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        )}
      </Field>
      <Button type="submit" size="lg" className="h-11 w-full" loading={signIn.isPending}>
        Sign in
      </Button>
    </form>
  );
}

/** Development only: pick a user to sign in as. The server refuses this unless DEV_LOGIN is set. */
function DevLogin({ next }: { next?: string }) {
  return (
    <div className="mt-6 border-t border-dashed border-line pt-4">
      <p className="mb-2 text-[12px] font-bold uppercase tracking-wide text-warning">Development sign-in</p>
      <form action="/api/auth/dev-login" method="get" className="flex gap-2">
        <input type="hidden" name="next" value={next ?? "/"} />
        <input
          name="user"
          inputMode="numeric"
          placeholder="User id"
          className="h-10 w-28 rounded-control border border-control-line bg-field px-3 placeholder:text-faint"
          aria-label="User id"
        />
        <Button type="submit" variant="secondary" className="h-10">
          Sign in as user
        </Button>
      </form>
    </div>
  );
}
