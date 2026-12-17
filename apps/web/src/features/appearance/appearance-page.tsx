// Choosing how the app looks. Everything applies at once and is saved by itself. A manager chooses for the
// company; anyone else for themself, starting from the company's look.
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
import { useQueryClient } from "@tanstack/react-query";
import { Check, RotateCcw } from "lucide-react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/layout/app-shell";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/display";
import { Checkbox } from "@/components/ui/field";
import { Segmented } from "@/components/ui/segmented";
import { api, call, errorMessage } from "@/lib/api";
import {
  applyAppearance,
  deviceStandard,
  forgetOldSettings,
  loadFont,
  saving,
  useAppearance,
} from "@/lib/appearance";
import { isManager, meQuery, useCompany, useMe } from "@/lib/auth";
import { BACKGROUNDS, type Background, backgroundById, backgroundCss } from "@/lib/backgrounds";
import { forgetTheme, pickedTheme, type Theme, useTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

const same = (a: Appearance, b: Appearance) =>
  (Object.keys(STANDARD) as Array<keyof Appearance>).every((k) => a[k] === b[k]);

/** Apply now, and save shortly after the last change. */
function useSaveAppearance() {
  const qc = useQueryClient();
  const timer = useRef<number>(undefined);
  // Null goes back to the company's look (a manager: to the standard one).
  const waiting = useRef<Appearance | null>(undefined);
  const send = async () => {
    const look = waiting.current;
    if (look === undefined) return;
    waiting.current = undefined;
    try {
      await (look
        ? call(api.profiles.me.appearance.$put({ json: look }))
        : call(api.profiles.me.appearance.$delete()));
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
    qc.setQueryData(meQuery.queryKey, (old) => {
      if (!old?.user) return old;
      if (isManager(old.user)) return { ...old, company: { ...old.company, look: next } };
      return { ...old, user: { ...old.user, appearance: next } };
    });
    applyAppearance(next ?? qc.getQueryData(meQuery.queryKey)?.company.look ?? deviceStandard());
    waiting.current = next;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(send, 500);
  };
}

export function AppearancePage() {
  const look = useAppearance();
  const save = useSaveAppearance();
  const me = useMe();
  const company = useCompany();
  const manager = isManager(me);
  const [mode, setTheme] = useTheme();
  const setMode = (next: Theme) => {
    setTheme(next);
    if (manager)
      call(api.customize.mode.$put({ json: { mode: next } })).catch((err) => toast.error(errorMessage(err)));
  };
  const reset = () => {
    save(null);
    if (!manager) forgetTheme(company.mode);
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
        subtitle={
          manager
            ? "For the whole company. Everyone sees it, except people who have chosen their own."
            : "Only for you. It starts as your company's theme and changes nothing for anyone else."
        }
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
            <Button
              variant="secondary"
              disabled={manager ? same(look, STANDARD) : !me.appearance && !pickedTheme()}
              onClick={reset}
            >
              <RotateCcw /> {manager ? "Standard look" : "Use company theme"}
            </Button>
          </>
        }
      />
      <div className="grid gap-4">
        <Panel>
          <PanelHeader title="Themes" description="One press sets everything below. Then change any part." />
          <div className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 p-4 sm:grid-cols-[repeat(3,minmax(0,1fr))] xl:grid-cols-[repeat(5,minmax(0,1fr))]">
            {THEMES.map((t) => (
              <Choice key={t.id} name={t.name} chosen={same(look, t.look)} onClick={() => save(t.look)}>
                <Sample look={t.look} mode={mode} />
              </Choice>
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
          <PanelHeader title="Sidebar" description={manager ? "Also used on the sign-in page." : undefined} />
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
  chosen,
  onClick,
  children,
}: {
  name: string;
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
    </button>
  );
}

/** A tiny page in this look. */
function Sample({ look, mode }: { look: Appearance; mode: "light" | "dark" }) {
  const surface = surfaceOf(look).colors[mode];
  const ink = inkOf(look).colors[mode];
  const accent = accentOf(look).colors[mode];
  const side = look.sidebar ? backgroundCss(backgroundById(look.background)) : surface.panel;
  return (
    <span className="flex h-24" style={{ background: surface.canvas }}>
      <span className="w-4 shrink-0" style={{ background: side }} />
      <span className="min-w-0 flex-1 p-2">
        <span className="block h-full rounded-control p-2 shadow-card" style={{ background: surface.panel }}>
          <span
            className="block truncate text-[14px] leading-tight font-bold"
            style={{ color: ink.text, fontFamily: fontOf(look).stack }}
          >
            Aa
          </span>
          <span className="mt-1.5 block h-1 w-4/5 rounded-full" style={{ background: ink.soft }} />
          <span className="mt-1 block h-1 w-1/2 rounded-full" style={{ background: ink.faint }} />
          <span className="mt-2 block h-2.5 w-8 rounded-sm" style={{ background: accent.fill }} />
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
