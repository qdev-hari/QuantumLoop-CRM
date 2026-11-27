import { X } from "lucide-react";
import { Dialog as D } from "radix-ui";
import { cn } from "@/lib/utils";

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

/**
 * A centred dialog on tablet and up; a bottom sheet on phones (PLAN 8.3). Enter and exit animate
 * opacity and transform only, via the data-state keyframes in styles/motion.css.
 */
export function DialogContent({
  title,
  description,
  children,
  className,
  size = "md",
  hideClose,
  ...props
}: Omit<React.ComponentProps<typeof D.Content>, "title"> & {
  title: React.ReactNode;
  description?: React.ReactNode;
  size?: "sm" | "md" | "lg" | "xl";
  hideClose?: boolean;
}) {
  const widths = { sm: "sm:max-w-md", md: "sm:max-w-xl", lg: "sm:max-w-3xl", xl: "sm:max-w-5xl" } as const;
  return (
    <D.Portal>
      <D.Overlay className="dialog-overlay fixed inset-0 z-50 bg-[var(--scrim)]" />
      <D.Content
        className={cn(
          "dialog-content fixed z-50 flex max-h-[92dvh] w-full flex-col bg-raised text-ink shadow-pop outline-none",
          "inset-x-0 bottom-0 rounded-t-2xl pb-safe",
          "sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:max-h-[86dvh] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl",
          widths[size],
          className,
        )}
        {...props}
      >
        <div className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-line-strong sm:hidden" aria-hidden />
        <div className="flex shrink-0 items-start gap-3 border-b border-line px-5 pb-3.5 pt-3 sm:pt-4">
          <div className="min-w-0 flex-1">
            <D.Title className="text-[17px] font-bold leading-snug">{title}</D.Title>
            {description ? (
              <D.Description className="mt-0.5 text-[13px] text-soft">{description}</D.Description>
            ) : (
              <D.Description className="sr-only">
                {typeof title === "string" ? title : "Dialog"}
              </D.Description>
            )}
          </div>
          {!hideClose && (
            <D.Close className="-mr-1.5 grid size-9 shrink-0 place-items-center rounded-control text-soft transition-colors hover:bg-panel-tint hover:text-ink">
              <X className="size-[18px]" />
              <span className="sr-only">Close</span>
            </D.Close>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4">{children}</div>
      </D.Content>
    </D.Portal>
  );
}

/** Sticky footer row for dialog actions. */
export function DialogFooter({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "sticky bottom-0 -mx-5 -mb-4 mt-5 flex flex-col-reverse gap-2 border-t border-line bg-raised px-5 py-3 sm:flex-row sm:justify-end",
        className,
      )}
    >
      {children}
    </div>
  );
}
