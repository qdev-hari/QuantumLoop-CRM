import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Link, Outlet } from "@tanstack/react-router";
import { Toaster } from "sonner";
import { ConfirmHost } from "@/components/ui/confirm";
import { TipProvider } from "@/components/ui/menu";
import { useTheme } from "@/lib/theme";

function Root() {
  const [theme] = useTheme();
  return (
    <TipProvider>
      <Outlet />
      <ConfirmHost />
      <Toaster
        theme={theme}
        position="bottom-right"
        visibleToasts={4}
        duration={4500}
        offset={{ bottom: 20 }}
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

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Root,
  notFoundComponent: NotFound,
});
