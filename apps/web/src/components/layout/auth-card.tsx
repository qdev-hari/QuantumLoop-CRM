import { STANDARD } from "@crm/shared/appearance";
import { AlertCircle } from "lucide-react";
import { FadeIn } from "@/components/motion";
import { backgroundById } from "@/lib/backgrounds";
import { useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { BackgroundCanvas } from "./background-canvas";
import { CompanyLogo } from "./company-logo";

/* The sign-in screens: the standard moving gradient, whatever theme is chosen, fills the left half (a band across
   the top on phones), and the card sits on the right half, white in light mode and dark grey in dark
   mode. The card keeps the Flask app's look (templates/auth_base.html): theme switch, the logo over
   a rule, then the page, at the sizes measured from the running Flask app. */

const BACKGROUND = backgroundById(STANDARD.background);

function ThemeSwitch() {
  const [theme, setTheme] = useTheme();
  return (
    <button
      type="button"
      onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
      aria-label="Switch between light and dark mode"
      className={cn(
        "absolute top-4 right-4 grid size-7 place-items-center rounded-control border text-[13px] leading-none transition-colors",
        "border-line text-faint hover:border-control-line hover:text-ink",
        " dark:bg-white/10 dark:text-[#dce6f6]",
      )}
    >
      <span aria-hidden>{theme === "dark" ? "☀" : "☾"}</span>
    </button>
  );
}

export function AuthCard({
  eyebrow,
  title,
  subtitle,
  brand,
  logoUrl,
  children,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: React.ReactNode;
  /** Shown instead of the QuantumLoop logo, on sites that are not QuantumLoop's. */
  brand?: string;
  /** The company's own logo, shown instead of its name. */
  logoUrl?: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-h-dvh grid-rows-[140px_minmax(0,1fr)] bg-panel nav:grid-cols-2 nav:grid-rows-1">
      <div className="relative overflow-hidden">
        <BackgroundCanvas background={BACKGROUND} className="absolute inset-0" />
      </div>
      <div className="grid place-items-center px-4 py-8 max-[520px]:p-4">
        <FadeIn className="w-full max-w-[460px]">
          <main
            className={cn(
              "relative rounded-panel border border-line bg-panel p-10 text-ink",
              "shadow-[0_18px_60px_rgba(20,22,27,0.08)] dark:shadow-[0_18px_60px_rgba(0,0,0,0.28)]",
              "max-[520px]:p-6",
            )}
          >
            <ThemeSwitch />
            <div
              className={cn(
                "mb-8 flex items-center border-b border-transparent pr-12 pb-6",
                "max-[520px]:mb-6 max-[520px]:pr-10 max-[520px]:pb-4",
              )}
            >
              {logoUrl ? (
                <CompanyLogo src={logoUrl} name={brand ?? ""} className="max-h-[64px] max-w-[290px]" />
              ) : brand ? (
                <span className="break-words text-[22px] font-bold leading-tight">{brand}</span>
              ) : (
                <>
                  <img
                    src="/logo.svg"
                    alt="QuantumLoop"
                    className={cn(
                      "h-auto max-h-[54px] w-auto max-w-[290px] dark:hidden",
                      "max-[520px]:max-h-[46px] max-[520px]:max-w-[235px]",
                    )}
                  />
                  <img
                    src="/logo-light.svg"
                    alt="QuantumLoop"
                    className={cn(
                      "hidden h-auto max-h-[54px] w-auto max-w-[290px] dark:block",
                      "max-[520px]:max-h-[46px] max-[520px]:max-w-[235px]",
                    )}
                  />
                </>
              )}
            </div>
            <div className="mb-6">
              {eyebrow && (
                <p className="mb-2 text-[11px] font-extrabold uppercase leading-[1.5] tracking-[0.11em] text-[#ff686d]">
                  {eyebrow}
                </p>
              )}
              <h1
                className={cn(
                  "mb-3 text-[40px] font-semibold leading-[1.1] tracking-[-0.01em] text-ink",
                  "max-[520px]:text-[32px]",
                )}
              >
                {title}
              </h1>
              {subtitle && <p className="max-w-[360px] text-[14px] leading-[1.5] text-soft">{subtitle}</p>}
            </div>
            {children}
          </main>
        </FadeIn>
      </div>
    </div>
  );
}

/** Error message under the heading (the old app's flash-error). */
export function AuthError({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="alert"
      className="mb-6 flex gap-2.5 rounded-control border border-transparent border-s-[3px] border-s-danger bg-danger-soft px-3.5 py-3 text-[13px] font-semibold leading-[1.45] text-danger"
    >
      <AlertCircle className="mt-px size-4 shrink-0" />
      <span>{children}</span>
    </div>
  );
}

/** Small boxed note with an icon (the old app's auth-device-note). */
export function AuthNote({
  icon,
  className,
  children,
}: {
  icon?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "mt-3 flex items-center gap-2 rounded-control border p-3 text-left text-[12px] leading-[1.45]",
        "border-transparent bg-[#f8f9fb] text-[#687080]",
        " dark:bg-white/[0.025] dark:text-[#8f96a6]",
        className,
      )}
    >
      {icon}
      <span>{children}</span>
    </div>
  );
}

/** "MANAGER ACCESS" style divider. */
export function AuthDivider({ children }: { children: React.ReactNode }) {
  return (
    <div className="mt-8 mb-4 flex items-center gap-3 text-[10px] uppercase leading-[1.5] tracking-[0.1em] text-[#737b8d] before:h-px before:flex-1 before:bg-white/75 before:content-[''] after:h-px after:flex-1 after:bg-white/75 after:content-[''] dark:before:bg-white/12 dark:after:bg-white/12">
      <span>{children}</span>
    </div>
  );
}

export function ShieldCheckIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" width="17" height="17" className="shrink-0 text-[#67d49c]">
      <path
        d="M12 3 5.5 5.7v5.5c0 4.2 2.7 8 6.5 9.3 3.8-1.3 6.5-5.1 6.5-9.3V5.7L12 3Zm3.1 7.1-3.7 4a1 1 0 0 1-1.5 0l-1.8-1.9 1.2-1.2 1.3 1.3 3.2-3.4 1.3 1.2Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function LockIcon() {
  return (
    <svg aria-hidden viewBox="0 0 24 24" width="18" height="18" className="!size-[18px] shrink-0">
      <path
        d="M12 2a5 5 0 0 0-3 9v2H7a2 2 0 0 0-2 2v5h14v-5a2 2 0 0 0-2-2h-2v-2a5 5 0 0 0-3-9Zm0 2a3 3 0 0 1 1 5.8V13h-2V9.8A3 3 0 0 1 12 4Zm-5 11h10v3H7v-3Z"
        fill="currentColor"
      />
    </svg>
  );
}
