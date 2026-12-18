import { type QueryClient, useQuery } from "@tanstack/react-query";
import { createRootRouteWithContext, Link, Outlet } from "@tanstack/react-router";
import { useEffect } from "react";
import { Toaster } from "sonner";
import { OfflineNotice } from "@/components/layout/offline-notice";
import { ConfirmHost } from "@/components/ui/confirm";
import { TipProvider } from "@/components/ui/menu";
import { ApiError, errorMessage } from "@/lib/api";
import { meQuery } from "@/lib/auth";
import { useOffline } from "@/lib/online";
import { followCompany, useTheme } from "@/lib/theme";

function Root() {
  const [theme] = useTheme();
  const offline = useOffline();
  // Read from the cache only: each page loads it. Other companies see their own name on the tab.
  const company = useQuery({ ...meQuery, enabled: false }).data?.company;
  useEffect(() => {
    if (company && !company.logo) document.title = company.name;
  }, [company]);
  const mode = company?.mode;
  useEffect(() => {
    if (mode !== undefined) followCompany(mode);
  }, [mode]);
  const icon = company?.iconUrl;
  useEffect(() => {
    if (!icon) return;
    const link = Object.assign(document.createElement("link"), {
      rel: "icon",
      type: "image/png",
      href: icon,
    });
    // Browsers choose among several, so the app's own step aside while the company's is there.
    const own = [...document.head.querySelectorAll('link[rel="icon"]')];
    for (const el of own) el.remove();
    document.head.append(link);
    return () => {
      link.remove();
      document.head.append(...own);
    };
  }, [icon]);
  return (
    <TipProvider>
      <Outlet />
      <OfflineNotice />
      <ConfirmHost />
      <Toaster
        theme={theme}
        position="bottom-right"
        visibleToasts={4}
        duration={4500}
        offset={{ bottom: offline ? 72 : 20 }}
        mobileOffset={{ bottom: 76 }}
        toastOptions={{
          classNames: {
            toast: "!rounded-lg !border-line !bg-raised !text-ink !shadow-pop !font-sans",
            description: "!text-soft",
          },
        }}
      />
    </TipProvider>
  );
}

function NotFound() {
  return (
    <div className="grid min-h-[60dvh] place-items-center px-6 text-center">
      <div>
        <p className="text-[13px] font-bold text-faint">404</p>
        <h1 className="mt-1 text-[22px] font-bold">That page does not exist</h1>
        <p className="mt-1 text-soft">It may have been moved or deleted.</p>
        <Link to="/" className="mt-4 inline-block font-semibold text-link hover:underline">
          Go to the dashboard
        </Link>
      </div>
    </div>
  );
}

const COMPANY_PROBLEMS: Record<string, string> = {
  unknown_company: "No company here",
  company_suspended: "This account is paused",
};

/** The address belongs to no company, its account is paused, or a page failed to load. */
function LoadError({ error }: { error: unknown }) {
  const company = error instanceof ApiError ? COMPANY_PROBLEMS[error.code] : undefined;
  return (
    <div className="grid min-h-[60dvh] place-items-center px-6 text-center">
      <div>
        <h1 className="text-[22px] font-bold">{company ?? "This page could not be loaded"}</h1>
        <p className="mt-1 text-soft">{errorMessage(error)}</p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-4 font-semibold text-link hover:underline"
        >
          Try again
        </button>
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Root,
  notFoundComponent: NotFound,
  errorComponent: LoadError,
});
