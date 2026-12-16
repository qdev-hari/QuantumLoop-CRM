import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { AuthCard, AuthError, AuthNote } from "@/components/layout/auth-card";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { ApiError, call, errorMessage } from "@/lib/api";
import { adminMe, platform } from "./api";

const BRAND = "Platform administration";
const codeInput = {
  inputMode: "numeric",
  autoComplete: "one-time-code",
  maxLength: 6,
  pattern: "[0-9]{6}",
  placeholder: "6 digits",
} as const;
const digits = (s: string) => s.replace(/\D/g, "");

export function SignIn() {
  const qc = useQueryClient();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const login = useMutation({
    mutationFn: () => call(platform.login.$post({ json: { email, password, code } })),
    meta: { silent: true },
    onSuccess: (r) => qc.setQueryData(adminMe.queryKey, r),
    onError: () => setCode(""),
  });
  return (
    <AuthCard title="Super admin" subtitle="Manage the companies on this platform." brand={BRAND}>
      {login.isError && <AuthError>{errorMessage(login.error)}</AuthError>}
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          login.mutate();
        }}
      >
        <Field label="Email" required>
          {(p) => (
            <Input
              {...p}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="username"
              autoFocus
              required
            />
          )}
        </Field>
        <Field label="Password" required>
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
        <Field label="Code from your authenticator app" required>
          {(p) => (
            <Input
              {...p}
              {...codeInput}
              value={code}
              onChange={(e) => setCode(digits(e.target.value))}
              required
            />
          )}
        </Field>
        <Button type="submit" size="lg" className="mt-2 h-11 w-full" loading={login.isPending}>
          Sign in
        </Button>
      </form>
      <AuthNote>Lost your phone or password? Another super admin can give you a new setup link.</AuthNote>
    </AuthCard>
  );
}

/** Opened from a one-time link: choose a password and add the authenticator app. */
export function Setup({ token, onDone }: { token: string; onDone: () => void }) {
  const qc = useQueryClient();
  const start = useQuery({
    queryKey: ["platform", "setup", token],
    queryFn: () => call(platform.setup.start.$post({ json: { token } })),
    // Asking again would make a new key and spoil the one already typed into the phone.
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [code, setCode] = useState("");
  const finish = useMutation({
    mutationFn: () =>
      call(platform.setup.finish.$post({ json: { token, secret: start.data!.secret, password, code } })),
    meta: { silent: true },
    onSuccess: (r) => {
      qc.setQueryData(adminMe.queryKey, r);
      onDone();
    },
    onError: () => setCode(""),
  });
  const fields = finish.error instanceof ApiError ? finish.error.fields : undefined;
  const mismatch = again !== "" && again !== password;

  if (start.isError)
    return (
      <AuthCard title="Link not valid" brand={BRAND}>
        <AuthError>{errorMessage(start.error)}</AuthError>
        <Button variant="secondary" onClick={onDone}>
          Go to sign in
        </Button>
      </AuthCard>
    );
  if (!start.data) return null;
  return (
    <AuthCard
      title={`Welcome, ${start.data.name}`}
      subtitle={`Set up super admin access for ${start.data.email}.`}
      brand={BRAND}
    >
      {finish.isError && !fields && <AuthError>{errorMessage(finish.error)}</AuthError>}
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (password === again) finish.mutate();
        }}
      >
        <input type="email" autoComplete="username" value={start.data.email} readOnly hidden />
        <Field label="Choose a password" hint="At least 12 characters." error={fields?.password} required>
          {(p) => (
            <Input
              {...p}
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              minLength={12}
              autoFocus
              required
            />
          )}
        </Field>
        <Field label="Password again" error={mismatch ? "The passwords are different." : null} required>
          {(p) => (
            <Input
              {...p}
              type="password"
              value={again}
              onChange={(e) => setAgain(e.target.value)}
              autoComplete="new-password"
              required
            />
          )}
        </Field>
        <div className="grid gap-2 rounded-control border border-line bg-panel-tint p-3.5 text-[13px] leading-[1.5]">
          <p>
            In Google Authenticator, Microsoft Authenticator or a similar app, choose <b>Enter a setup key</b>
            , then type this key. Pick <b>Time based</b> if it asks.
          </p>
          <p className="select-all break-words font-mono text-[15px] font-bold tracking-wide text-ink">
            {start.data.secret.match(/.{4}/g)!.join(" ")}
          </p>
          <a href={start.data.uri} className="font-semibold text-link hover:underline">
            On this phone? Open it in your app
          </a>
        </div>
        <Field label="Code the app shows now" error={fields?.code} required>
          {(p) => (
            <Input
              {...p}
              {...codeInput}
              value={code}
              onChange={(e) => setCode(digits(e.target.value))}
              required
            />
          )}
        </Field>
        <Button type="submit" size="lg" className="mt-2 h-11 w-full" loading={finish.isPending}>
          Finish and sign in
        </Button>
      </form>
    </AuthCard>
  );
}
