import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger, Tip } from "@/components/ui/menu";
import { Segmented } from "@/components/ui/segmented";
import { useTheme } from "@/lib/theme";

/** The rail's button: light or dark, and nothing else. Everything about looks is on the Appearance page. */
export function ThemeMenu({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tip label="Light or dark" side="right">
        <PopoverTrigger asChild>{children}</PopoverTrigger>
      </Tip>
      <PopoverContent side="right" align="end" className="w-[200px] p-2">
        <Segmented
          label="Light or dark"
          value={theme}
          onChange={setTheme}
          options={[
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
          className="grid w-full grid-cols-2 [&>button]:justify-center"
        />
      </PopoverContent>
    </Popover>
  );
}
