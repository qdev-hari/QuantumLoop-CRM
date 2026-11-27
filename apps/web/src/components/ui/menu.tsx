import { DropdownMenu as M, Popover as P, Tooltip as T } from "radix-ui";
import { cn } from "@/lib/utils";

const popSurface =
  "pop-content z-50 min-w-44 overflow-hidden rounded-lg border border-line bg-raised p-1 text-ink shadow-pop outline-none";

export const Menu = M.Root;
export const MenuTrigger = M.Trigger;

export function MenuContent({ className, align = "end", ...props }: React.ComponentProps<typeof M.Content>) {
  return (
    <M.Portal>
      <M.Content
        sideOffset={6}
        align={align}
        collisionPadding={8}
        className={cn(popSurface, className)}
        {...props}
      />
    </M.Portal>
  );
}

export function MenuItem({
  className,
  danger,
  ...props
}: React.ComponentProps<typeof M.Item> & { danger?: boolean }) {
  return (
    <M.Item
      className={cn(
        "flex min-h-9 cursor-pointer select-none items-center gap-2.5 rounded-md px-2.5 text-[13.5px] font-medium outline-none transition-colors data-[disabled]:pointer-events-none data-[highlighted]:bg-panel-tint data-[disabled]:opacity-50 [&_svg]:size-4 [&_svg]:text-soft",
        danger && "text-danger [&_svg]:text-danger data-[highlighted]:bg-danger-soft",
        className,
      )}
      {...props}
    />
  );
}

export const MenuSeparator = () => <M.Separator className="-mx-1 my-1 h-px bg-line" />;
export const MenuLabel = ({ children }: { children: React.ReactNode }) => (
  <M.Label className="px-2.5 py-1.5 text-[12px] font-semibold text-faint">{children}</M.Label>
);

export const Popover = P.Root;
export const PopoverTrigger = P.Trigger;
export const PopoverAnchor = P.Anchor;
export const PopoverClose = P.Close;

export function PopoverContent({
  className,
  align = "start",
  ...props
}: React.ComponentProps<typeof P.Content>) {
  return (
    <P.Portal>
      <P.Content
        sideOffset={6}
        align={align}
        collisionPadding={8}
        className={cn(popSurface, "p-3", className)}
        {...props}
      />
    </P.Portal>
  );
}

export function Tip({
  label,
  children,
  side = "top",
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  side?: "top" | "bottom" | "left" | "right";
}) {
  return (
    <T.Root delayDuration={350}>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content
          side={side}
          sideOffset={6}
          className="pop-content z-[60] max-w-64 rounded-md bg-ink px-2.5 py-1.5 text-[12.5px] font-semibold text-canvas shadow-pop"
        >
          {label}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}

export const TipProvider = T.Provider;
