import { motion } from "motion/react";
import { useId, useState } from "react";
import { spring } from "@/components/motion";
import { Popover, PopoverContent, PopoverTrigger, Tip } from "@/components/ui/menu";
import { Segmented } from "@/components/ui/segmented";
import { BACKGROUNDS, type Background, backgroundCss } from "@/lib/backgrounds";
import { useBackground, useSidebarGradient, useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

/** On/off switch with a sliding knob. */
function Switch({
  checked,
  onChange,
  labelledBy,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  labelledBy: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full p-[3px] transition-colors duration-150",
        checked ? "justify-end bg-primary" : "justify-start bg-line",
      )}
    >
      <motion.span
        layout
        transition={spring}
        className="block size-4 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.25)]"
      />
    </button>
  );
}

function Swatches({
  label,
  items,
  value,
  onChange,
}: {
  label: string;
  items: Background[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <fieldset className="mt-3">
      <legend className="mb-2 text-[12px] font-semibold text-soft">{label}</legend>
      <div className="grid grid-cols-[repeat(8,28px)] justify-between gap-y-2">
        {items.map((b) => {
          const selected = b.id === value;
          return (
            <button
              key={b.id}
              type="button"
              aria-pressed={selected}
              aria-label={b.name}
              title={b.name}
              onClick={() => onChange(b.id)}
              style={{ background: backgroundCss(b, 135) }}
              className={cn(
                "size-7 rounded-control shadow-[inset_0_0_0_1px_rgb(0_0_0/0.12)] transition-transform duration-150 hover:scale-110 active:scale-95",
                selected && "ring-2 ring-ink ring-offset-2 ring-offset-raised",
              )}
            />
          );
        })}
      </div>
    </fieldset>
  );
}

const GRADIENTS = BACKGROUNDS.filter((b) => b.kind === "gradient");
const SOLIDS = BACKGROUNDS.filter((b) => b.kind === "solid");

/** The rail's theme button: light or dark, and the background behind the sidebar and sign-in page. */
export function ThemeMenu({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  const [sidebar, setSidebar] = useSidebarGradient();
  const [background, setBackground] = useBackground();
  const id = useId();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip label="Theme" side="right">
        <PopoverTrigger asChild>{children}</PopoverTrigger>
      </Tip>
      <PopoverContent
        side="right"
        align="end"
        className="max-h-[calc(100dvh-16px)] w-[300px] overflow-y-auto p-3.5"
      >
        <p className="mb-2.5 text-[14px] font-bold">Theme</p>
        <Segmented
          label="Colour mode"
          value={theme}
          onChange={setTheme}
          options={[
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
          className="grid w-full grid-cols-2 [&>button]:justify-center"
        />
        <div className="mt-3.5 border-t border-line pt-3.5">
          <div className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <p id={`${id}-sidebar`} className="text-[13.5px] font-semibold leading-[1.4]">
                Sidebar background
              </p>
              <p className="mt-0.5 text-[12px] leading-[1.45] text-soft">Also used on the sign-in page.</p>
            </div>
            <Switch checked={sidebar} onChange={setSidebar} labelledBy={`${id}-sidebar`} />
          </div>
          <Swatches label="Gradients" items={GRADIENTS} value={background.id} onChange={setBackground} />
          <Swatches label="Solid colours" items={SOLIDS} value={background.id} onChange={setBackground} />
          <p className="mt-3 text-[12px] leading-[1.45] text-soft" aria-live="polite">
            <span className="font-semibold text-ink">{background.name}</span> · {background.note}
          </p>
        </div>
      </PopoverContent>
    </Popover>
  );
}
