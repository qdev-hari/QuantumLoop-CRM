// The choices of how the app looks. Everything applies at once and is saved by itself. The CRM
// (appearance-page.tsx) and the super admin site use it, each saying where a choice is kept.
import {
  ACCENTS,
  type Appearance,
  accentOf,
  FONTS,
  fontOf,
  fontUrl,
  INKS,
  inkOf,
  STANDARD,
  SURFACES,
  surfaceOf,
  THEMES,
} from "@crm/shared/appearance";
import { Check, RotateCcw } from "lucide-react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/shell-frame";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/display";
import { Checkbox } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { errorMessage } from "@/lib/api";
import { applyAppearance, forgetOldSettings, loadFont, saving, useAppearance } from "@/lib/appearance";
import { BACKGROUNDS, type Background, backgroundById, backgroundCss } from "@/lib/backgrounds";
import { type Theme, useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

/** Standard and the others that colour the sidebar, then the quiet ones that leave it plain. */
const THEME_GROUPS = [
  { label: "With a coloured sidebar", themes: THEMES.filter((t) => t.look.sidebar) },
  { label: "Quiet", themes: THEMES.filter((t) => !t.look.sidebar) },
];

export const same = (a: Appearance, b: Appearance) =>
  (Object.keys(STANDARD) as Array<keyof Appearance>).every((k) => a[k] === b[k]);

/** Apply now, and save shortly after the last change. Null goes back to the look it starts from. */
export function useSaveLook(
  store: (look: Appearance | null) => Promise<unknown>,
  /** Put the choice where the rest of the app reads it; gives back what to draw. */
  remember: (look: Appearance | null) => Appearance,
) {
  const timer = useRef<number>(undefined);
  const waiting = useRef<Appearance | null>(undefined);
  const latest = useRef(store);
  latest.current = store;
  const send = async () => {
    const look = waiting.current;
    if (look === undefined) return;
    waiting.current = undefined;
    try {
      await latest.current(look);
    } catch (err) {
      toast.error(`This look is not saved yet. ${errorMessage(err)}`);
    } finally {
      if (waiting.current === undefined) saving.on = false;
    }
  };
  // Leaving the page straight after a choice still saves it.
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      void send();
    },
    [],
  );
  return (next: Appearance | null) => {
    forgetOldSettings();
    saving.on = true;
    applyAppearance(remember(next));
    waiting.current = next;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(send, 500);
  };
}

export function LookEditor({
  subtitle,
  save,
  onMode,
  reset,
}: {
  subtitle: string;
  save: (look: Appearance) => void;
  /** Light or dark was pressed; this device already shows it. */
  onMode?: (mode: Theme) => void;
  reset: { label: string; disabled: boolean; run: () => void };
}) {
  const look = useAppearance();
  const [mode, setTheme] = useTheme();
  const setMode = (next: Theme) => {
    setTheme(next);
    onMode?.(next);
  };
  const set = (patch: Partial<Appearance>) => save({ ...look, ...patch });

  // The browser fetches a font's letters only once something is written in it.
  useEffect(() => {
    for (const f of FONTS) loadFont(fontUrl(f));
  }, []);

  return (
    <>
      <PageHeader
        title="Appearance"
        subtitle={subtitle}
        actions={
          <>
            <Segmented
              label="Light or dark"
              value={mode}
              onChange={setMode}
              options={[
                { value: "light", label: "Light" },
                { value: "dark", label: "Dark" },
              ]}
            />
            <Button variant="secondary" disabled={reset.disabled} onClick={reset.run}>
              <RotateCcw /> {reset.label}
            </Button>
          </>
        }
      />
      <div className="grid gap-4">
        <Panel>
          <PanelHeader title="Themes" description="One press sets everything below. Then change any part." />
          <div className="grid gap-5 p-4">
            {THEME_GROUPS.map((g) => (
              <fieldset key={g.label} className="min-w-0">
                <legend className="mb-2.5 text-[12.5px] font-semibold text-soft">{g.label}</legend>
                <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 sm:grid-cols-[repeat(4,minmax(0,1fr))]">
                  {g.themes.map((t) => (
                    <Choice
                      key={t.id}
                      name={t.name}
                      note={t.note}
                      chosen={same(look, t.look)}
                      onClick={() => save(t.look)}
                    >
                      <Sample look={t.look} mode={mode} />
                    </Choice>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
        </Panel>

        <div className="grid items-start gap-4 lg:grid-cols-[repeat(2,minmax(0,1fr))]">
          <Panel>
            <PanelHeader title="Background" />
            <div className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-3 p-4 sm:grid-cols-[repeat(4,minmax(0,1fr))]">
              {SURFACES.map((s) => {
                const c = s.colors[mode];
                return (
                  <Choice
                    key={s.id}
                    name={s.name}
                    chosen={look.surface === s.id}
                    onClick={() => set({ surface: s.id })}
                  >
                    <span className="grid h-14 p-2" style={{ background: c.canvas }}>
                      <span className="rounded-control shadow-card" style={{ background: c.panel }} />
                    </span>
                  </Choice>
                );
              })}
            </div>
          </Panel>

          <Panel>
            <PanelHeader title="Text colour" />
            <div className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-3 p-4 sm:grid-cols-[repeat(4,minmax(0,1fr))]">
              {INKS.map((i) => {
                const c = i.colors[mode];
                return (
                  <Choice
                    key={i.id}
                    name={i.name}
                    chosen={look.ink === i.id}
                    onClick={() => set({ ink: i.id })}
                  >
                    <span
                      className="flex h-14 items-center justify-center gap-1.5 font-bold"
                      style={{ background: surfaceOf(look).colors[mode].panel }}
                    >
                      <span className="text-[20px]" style={{ color: c.text }}>
                        Aa
                      </span>
                      <span className="text-[14px]" style={{ color: c.soft }}>
                        Aa
                      </span>
                    </span>
                  </Choice>
                );
              })}
            </div>
          </Panel>

          <Panel>
            <PanelHeader title="Font" />
            <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 p-4">
              {FONTS.map((f) => (
                <Choice
                  key={f.id}
                  name={f.note}
                  chosen={look.font === f.id}
                  onClick={() => set({ font: f.id })}
                >
                  <span className="grid h-16 content-center px-3 text-left" style={{ fontFamily: f.stack }}>
                    <span className="truncate text-[15px] font-semibold">{f.name}</span>
                    <span className="truncate text-[13px] text-soft">Aa ₹1,25,000</span>
                  </span>
                </Choice>
              ))}
            </div>
          </Panel>

          <Panel>
            <PanelHeader title="Buttons and links" />
            <div className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-3 p-4 sm:grid-cols-[repeat(4,minmax(0,1fr))]">
              {ACCENTS.map((a) => {
                const c = a.colors[mode];
                return (
                  <Choice
                    key={a.id}
                    name={a.name}
                    chosen={look.accent === a.id}
                    onClick={() => set({ accent: a.id })}
                  >
                    <span className="grid h-16 content-center justify-items-center gap-1">
                      <span
                        className="rounded-control px-2.5 py-1 text-[12px] font-semibold text-white"
                        style={{ background: c.fill }}
                      >
                        Save
                      </span>
                      <span className="text-[12px] font-semibold" style={{ color: c.ink }}>
                        Link
                      </span>
                    </span>
                  </Choice>
                );
              })}
            </div>
          </Panel>
        </div>

        <Panel>
          <PanelHeader title="Sidebar" />
          <div className="grid gap-4 p-4">
            <Checkbox
              label="Show a background behind the sidebar"
              checked={look.sidebar}
              onChange={(e) => set({ sidebar: e.target.checked })}
            />
            <Swatches
              label="Moving gradients"
              items={BACKGROUNDS.filter((b) => b.kind === "gradient")}
              look={look}
              onChange={(background) => set({ background, sidebar: true })}
            />
            <Swatches
              label="Solid colours"
              items={BACKGROUNDS.filter((b) => b.kind === "solid")}
              look={look}
              onChange={(background) => set({ background, sidebar: true })}
            />
          </div>
        </Panel>
      </div>
    </>
  );
}

function Choice({
  name,
  note,
  chosen,
  onClick,
  children,
}: {
  name: string;
  /** A few words under the name. */
  note?: string;
  chosen: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onClick}
      className="group min-w-0 text-left focus-visible:outline-none"
    >
      <span
        className={cn(
          "relative block overflow-hidden rounded-panel bg-field transition-shadow duration-150 group-focus-visible:ring-2 group-focus-visible:ring-focus",
          chosen ? "ring-2 ring-primary" : "group-hover:ring-2 group-hover:ring-field-hover",
        )}
      >
        {children}
        {chosen && (
          <span className="absolute top-1 right-1 grid size-5 place-items-center rounded-full bg-primary text-primary-ink">
            <Check className="size-3" strokeWidth={3} aria-hidden />
          </span>
        )}
      </span>
      <span
        className={cn(
          "mt-1.5 block truncate text-[12.5px] font-semibold",
          chosen ? "text-ink" : "text-soft group-hover:text-ink",
        )}
      >
        {name}
      </span>
      {note && <span className="block truncate text-[12px] leading-[1.4] text-faint">{note}</span>}
    </button>
  );
}

/** A tiny page in this look: the rail, the menu beside it, and a card with a button. */
function Sample({ look, mode }: { look: Appearance; mode: "light" | "dark" }) {
  const surface = surfaceOf(look).colors[mode];
  const ink = inkOf(look).colors[mode];
  const accent = accentOf(look).colors[mode];
  const bg = backgroundById(look.background);
  const coloured = look.sidebar;
  // As globals.css draws it: white over the background in light mode, a dark veil in dark mode.
  const veil = !coloured
    ? surface.panel
    : mode === "dark"
      ? "rgb(19 20 22 / 0.78)"
      : `rgb(255 255 255 / ${bg.deep ? 0.07 : 0.5})`;
  const onMenu = !coloured ? ink.soft : mode === "dark" || bg.panelInk === "light" ? "#ffffff" : "#16233a";
  return (
    <span className="flex h-[104px]" style={{ background: surface.canvas }}>
      <span
        className="flex w-[34%] max-w-[72px] shrink-0"
        style={{ background: coloured ? backgroundCss(bg) : surface.tint }}
      >
        <span className="w-[28%] shrink-0" />
        <span
          className="grid min-w-0 flex-1 content-start gap-[5px] px-1.5 pt-3"
          style={{ background: veil }}
        >
          <span className="block h-[5px] w-full rounded-full opacity-90" style={{ background: onMenu }} />
          <span className="block h-[5px] w-3/4 rounded-full opacity-45" style={{ background: onMenu }} />
          <span className="block h-[5px] w-4/5 rounded-full opacity-45" style={{ background: onMenu }} />
        </span>
      </span>
      <span className="min-w-0 flex-1 p-2">
        <span className="block h-full rounded-control p-2 shadow-card" style={{ background: surface.panel }}>
          <span
            className="block truncate text-[15px] leading-tight font-bold"
            style={{ color: ink.text, fontFamily: fontOf(look).stack }}
          >
            Aa
          </span>
          <span className="mt-1.5 block h-1 w-4/5 rounded-full" style={{ background: ink.soft }} />
          <span className="mt-1 block h-1 w-1/2 rounded-full" style={{ background: ink.faint }} />
          <span className="mt-2.5 block h-3 w-9 rounded-[4px]" style={{ background: accent.fill }} />
        </span>
      </span>
    </span>
  );
}

function Swatches({
  label,
  items,
  look,
  onChange,
}: {
  label: string;
  items: Background[];
  look: Appearance;
  onChange: (id: string) => void;
}) {
  return (
    <fieldset className={cn("min-w-0", !look.sidebar && "opacity-60")}>
      <legend className="mb-2 text-[12.5px] font-semibold text-soft">{label}</legend>
      <div className="flex flex-wrap gap-2.5">
        {items.map((b) => {
          const chosen = b.id === look.background;
          return (
            <button
              key={b.id}
              type="button"
              aria-pressed={chosen}
              aria-label={b.name}
              title={b.name}
              onClick={() => onChange(b.id)}
              style={{ background: backgroundCss(b, 135) }}
              className={cn(
                "size-9 rounded-control shadow-[inset_0_0_0_1px_rgb(128_128_128/0.25)] transition-transform duration-150 hover:scale-110 active:scale-95",
                chosen && "ring-2 ring-ink ring-offset-2 ring-offset-panel",
              )}
            />
          );
        })}
      </div>
    </fieldset>
  );
}
