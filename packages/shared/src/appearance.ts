// How the app looks for one person: a background, a text colour, a button colour and a font, each picked
// from a fixed set. No colours or fonts of one's own: every mix of these has been checked for reading
// (appearance.test.ts), in light and in dark. "standard" adds nothing, so the app looks as it always did.

/** A light and a dark version of the same choice. */
type Pair<T> = { light: T; dark: T };
type SurfaceColors = { canvas: string; panel: string; tint: string; raised: string };
type InkColors = { text: string; soft: string; faint: string };
/** `fill`: buttons, with white text on them. `ink`: links and icons. */
type AccentColors = { fill: string; ink: string };

export type Surface = { id: string; name: string; colors: Pair<SurfaceColors> };
export type Ink = { id: string; name: string; colors: Pair<InkColors> };
export type Accent = { id: string; name: string; colors: Pair<AccentColors> };
export type Font = {
  id: string;
  name: string;
  note: string;
  stack: string;
  /** The family as Google Fonts spells it, with its weights. None for the standard one, always loaded. */
  google?: string;
};

const FALLBACK = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';

/** The colours of globals.css, repeated for the swatches and the reading checks. */
export const SURFACES: Surface[] = [
  {
    id: "standard",
    name: "Standard",
    colors: {
      light: { canvas: "#f7fafe", panel: "#ffffff", tint: "#f2f5fa", raised: "#ffffff" },
      dark: { canvas: "#131416", panel: "#1d1e21", tint: "#232428", raised: "#26272b" },
    },
  },
  {
    id: "paper",
    name: "Plain",
    colors: {
      light: { canvas: "#ffffff", panel: "#f6f7f9", tint: "#eceef2", raised: "#ffffff" },
      dark: { canvas: "#000000", panel: "#121214", tint: "#1a1a1d", raised: "#1c1c20" },
    },
  },
  {
    id: "grey",
    name: "Cool grey",
    colors: {
      light: { canvas: "#e9ecf0", panel: "#ffffff", tint: "#f1f3f6", raised: "#ffffff" },
      dark: { canvas: "#1a1d22", panel: "#252930", tint: "#2c3139", raised: "#2f343d" },
    },
  },
  {
    id: "snow",
    name: "Snow",
    colors: {
      light: { canvas: "#f6f6f7", panel: "#ffffff", tint: "#efeff1", raised: "#ffffff" },
      dark: { canvas: "#0b0c0e", panel: "#141518", tint: "#1b1c20", raised: "#1e2024" },
    },
  },
  {
    id: "warm",
    name: "Warm paper",
    colors: {
      light: { canvas: "#f7f6f3", panel: "#ffffff", tint: "#f1efea", raised: "#ffffff" },
      dark: { canvas: "#191919", panel: "#202020", tint: "#282828", raised: "#2b2b2b" },
    },
  },
  {
    id: "mist",
    name: "Mist",
    colors: {
      light: { canvas: "#f4f7fb", panel: "#ffffff", tint: "#ebf0f6", raised: "#ffffff" },
      dark: { canvas: "#0a1726", panel: "#102236", tint: "#162b42", raised: "#193049" },
    },
  },
  {
    id: "slate",
    name: "Slate",
    colors: {
      light: { canvas: "#f6f8fa", panel: "#ffffff", tint: "#eef1f4", raised: "#ffffff" },
      dark: { canvas: "#0d1117", panel: "#161b22", tint: "#1c222b", raised: "#20262e" },
    },
  },
  {
    id: "arctic",
    name: "Arctic",
    colors: {
      light: { canvas: "#eceff4", panel: "#fafbfc", tint: "#e5e9f0", raised: "#ffffff" },
      dark: { canvas: "#1c2028", panel: "#252a34", tint: "#2a303b", raised: "#2d333f" },
    },
  },
  {
    id: "night",
    name: "Night",
    colors: {
      light: { canvas: "#f3f3f9", panel: "#ffffff", tint: "#ebebf5", raised: "#ffffff" },
      dark: { canvas: "#16161e", panel: "#1a1b26", tint: "#212332", raised: "#24283b" },
    },
  },
  {
    id: "cream",
    name: "Cream",
    colors: {
      light: { canvas: "#f6efdf", panel: "#fffcf4", tint: "#f4ecdb", raised: "#fffdf8" },
      dark: { canvas: "#181510", panel: "#231f18", tint: "#2b261e", raised: "#2e2920" },
    },
  },
  {
    id: "mint",
    name: "Mint",
    colors: {
      light: { canvas: "#e4f3ea", panel: "#fbfffc", tint: "#e6f2eb", raised: "#ffffff" },
      dark: { canvas: "#0f1714", panel: "#18231e", tint: "#1e2b25", raised: "#213029" },
    },
  },
  {
    id: "sky",
    name: "Sky",
    colors: {
      light: { canvas: "#e0eefb", panel: "#fbfdff", tint: "#e3eefa", raised: "#ffffff" },
      dark: { canvas: "#0d1520", panel: "#162130", tint: "#1c2939", raised: "#1f2d3f" },
    },
  },
  {
    id: "blush",
    name: "Blush",
    colors: {
      light: { canvas: "#fbe7ea", panel: "#fffafb", tint: "#f9e6e9", raised: "#ffffff" },
      dark: { canvas: "#1a1114", panel: "#26191d", tint: "#2e1f24", raised: "#322228" },
    },
  },
  {
    id: "lavender",
    name: "Lavender",
    colors: {
      light: { canvas: "#ebe6fa", panel: "#fdfcff", tint: "#ebe5f9", raised: "#ffffff" },
      dark: { canvas: "#14111d", panel: "#1f1b2b", tint: "#272235", raised: "#2a2539" },
    },
  },
];

export const INKS: Ink[] = [
  {
    id: "standard",
    name: "Standard",
    colors: {
      light: { text: "#16233a", soft: "#4a5b78", faint: "#5f6f8a" },
      dark: { text: "#edeef0", soft: "#b3b6bd", faint: "#8d919a" },
    },
  },
  {
    id: "black",
    name: "Black and white",
    colors: {
      light: { text: "#0c0c0d", soft: "#3a3a3d", faint: "#65656b" },
      dark: { text: "#ffffff", soft: "#d2d2d6", faint: "#a0a0a6" },
    },
  },
  {
    id: "grey",
    name: "Soft grey",
    colors: {
      light: { text: "#33383f", soft: "#50565f", faint: "#626872" },
      dark: { text: "#d5d8dd", soft: "#aeb2ba", faint: "#999ea6" },
    },
  },
  {
    id: "charcoal",
    name: "Charcoal",
    colors: {
      light: { text: "#37352f", soft: "#5f5d57", faint: "#696761" },
      dark: { text: "#ebebe9", soft: "#b9b8b4", faint: "#9f9e97" },
    },
  },
  {
    id: "slate",
    name: "Slate",
    colors: {
      light: { text: "#0a2540", soft: "#3f5165", faint: "#566779" },
      dark: { text: "#e6edf5", soft: "#adbccb", faint: "#8f9fb1" },
    },
  },
  {
    id: "polar",
    name: "Polar",
    colors: {
      light: { text: "#2e3440", soft: "#4c566a", faint: "#5a6478" },
      dark: { text: "#eceff4", soft: "#c9d1de", faint: "#a3adbf" },
    },
  },
  {
    id: "brown",
    name: "Brown",
    colors: {
      light: { text: "#3b2a1a", soft: "#5f4a36", faint: "#78624c" },
      dark: { text: "#f3e7d6", soft: "#c9b89f", faint: "#ab9c86" },
    },
  },
  {
    id: "green",
    name: "Deep green",
    colors: {
      light: { text: "#12382a", soft: "#35584a", faint: "#4d6d5e" },
      dark: { text: "#dff3e8", soft: "#a9c9b8", faint: "#86a494" },
    },
  },
  {
    id: "blue",
    name: "Deep blue",
    colors: {
      light: { text: "#0f2f63", soft: "#375283", faint: "#4f6792" },
      dark: { text: "#dfeaff", soft: "#a9bde0", faint: "#8b9ec1" },
    },
  },
  {
    id: "plum",
    name: "Plum",
    colors: {
      light: { text: "#3a1746", soft: "#5d3f68", faint: "#785c86" },
      dark: { text: "#f2e4f8", soft: "#c8b2d2", faint: "#ab97b4" },
    },
  },
];

export const ACCENTS: Accent[] = [
  {
    id: "standard",
    name: "Standard",
    colors: {
      light: { fill: "#293358", ink: "#2f5fa8" },
      dark: { fill: "#3b6fe0", ink: "#6ea8fe" },
    },
  },
  {
    // The app's first colours: navy buttons in light, red ones in dark.
    id: "classic",
    name: "Navy and red",
    colors: {
      light: { fill: "#293358", ink: "#2f5fa8" },
      dark: { fill: "#d8383e", ink: "#6ea8fe" },
    },
  },
  {
    id: "indigo",
    name: "Indigo",
    colors: { light: { fill: "#5a62d6", ink: "#4a52c4" }, dark: { fill: "#5c63d8", ink: "#a3a9ff" } },
  },
  {
    id: "violet",
    name: "Violet blue",
    colors: { light: { fill: "#5b4ff5", ink: "#5247e6" }, dark: { fill: "#5f55f7", ink: "#aaa4ff" } },
  },
  {
    // Green for what is done, blue for where it leads.
    id: "greenblue",
    name: "Green and blue",
    colors: { light: { fill: "#1a7f37", ink: "#0a5fc9" }, dark: { fill: "#218739", ink: "#6cb0ff" } },
  },
  {
    id: "frost",
    name: "Frost",
    colors: { light: { fill: "#48699a", ink: "#42638f" }, dark: { fill: "#4d72a6", ink: "#8fc1d3" } },
  },
  {
    id: "blue",
    name: "Blue",
    colors: { light: { fill: "#1a56c4", ink: "#1a56c4" }, dark: { fill: "#2563c9", ink: "#86b5ff" } },
  },
  {
    id: "teal",
    name: "Teal",
    colors: { light: { fill: "#0b6871", ink: "#0b6871" }, dark: { fill: "#0b7480", ink: "#5fd0d8" } },
  },
  {
    id: "green",
    name: "Green",
    colors: { light: { fill: "#1c6b47", ink: "#1c6b47" }, dark: { fill: "#1f7a50", ink: "#6fd6a1" } },
  },
  {
    id: "purple",
    name: "Purple",
    colors: { light: { fill: "#6431b8", ink: "#6431b8" }, dark: { fill: "#7040c9", ink: "#bda1ff" } },
  },
  {
    id: "rose",
    name: "Rose",
    colors: { light: { fill: "#ab1d58", ink: "#ab1d58" }, dark: { fill: "#b8286a", ink: "#ff99c1" } },
  },
  {
    id: "orange",
    name: "Burnt orange",
    colors: { light: { fill: "#98420e", ink: "#98420e" }, dark: { fill: "#ad4d12", ink: "#ffad70" } },
  },
  {
    id: "graphite",
    name: "Graphite",
    colors: { light: { fill: "#2b3038", ink: "#2b3038" }, dark: { fill: "#515866", ink: "#ccd1da" } },
  },
];

export const FONTS: Font[] = [
  { id: "standard", name: "Inter Tight", note: "Standard, compact", stack: `"Inter Tight", ${FALLBACK}` },
  {
    id: "inter",
    name: "Inter",
    note: "Clear and roomy",
    stack: `"Inter", ${FALLBACK}`,
    google: "Inter:wght@400..800",
  },
  {
    id: "roboto",
    name: "Roboto",
    note: "As on Android",
    stack: `"Roboto", ${FALLBACK}`,
    google: "Roboto:wght@400..800",
  },
  {
    id: "open-sans",
    name: "Open Sans",
    note: "Open and friendly",
    stack: `"Open Sans", ${FALLBACK}`,
    google: "Open+Sans:wght@400..800",
  },
  {
    id: "nunito",
    name: "Nunito",
    note: "Rounded and soft",
    stack: `"Nunito", ${FALLBACK}`,
    google: "Nunito:wght@400..800",
  },
  {
    id: "poppins",
    name: "Poppins",
    note: "Round and modern",
    stack: `"Poppins", ${FALLBACK}`,
    google: "Poppins:wght@400;500;600;700;800",
  },
  {
    id: "lora",
    name: "Lora",
    note: "Serif, like a book",
    stack: '"Lora", ui-serif, Georgia, "Times New Roman", serif',
    google: "Lora:wght@400..700",
  },
  {
    id: "atkinson",
    name: "Atkinson Hyperlegible",
    note: "Made for easy reading",
    stack: `"Atkinson Hyperlegible Next", ${FALLBACK}`,
    google: "Atkinson+Hyperlegible+Next:wght@400..800",
  },
];

export type Appearance = {
  surface: string;
  ink: string;
  accent: string;
  font: string;
  /** Show `background` behind the sidebar. */
  sidebar: boolean;
  /** One of the web app's sidebar backgrounds (lib/backgrounds.ts). */
  background: string;
};
/** A company's look, set by its managers: what everyone sees until they choose their own. */
export type CompanyTheme = {
  look: Appearance | null;
  /** Null is light. */
  mode: "light" | "dark" | null;
};
/** A quiet sidebar in the app's own colours. The moving gradient is a choice (the Aurora theme). */
export const STANDARD: Appearance = {
  surface: "standard",
  ink: "standard",
  accent: "standard",
  font: "standard",
  sidebar: false,
  background: "quantumloop",
};

/** Ready-made looks: one press sets everything. Each works in light and in dark. Those with
    `sidebar` on colour the sidebar; the rest leave it in the page's own colours. */
export const THEMES: Array<{ id: string; name: string; note: string; look: Appearance }> = [
  { id: "standard", name: "Standard", note: "The app's own navy and blue", look: STANDARD },
  {
    id: "focus",
    name: "Focus",
    note: "Sharp neutrals, indigo actions",
    look: {
      surface: "snow",
      ink: "black",
      accent: "indigo",
      font: "inter",
      sidebar: false,
      background: "graphite",
    },
  },
  {
    id: "notebook",
    name: "Notebook",
    note: "Warm paper, soft charcoal",
    look: {
      surface: "warm",
      ink: "charcoal",
      accent: "blue",
      font: "inter",
      sidebar: false,
      background: "cream",
    },
  },
  {
    id: "ledger",
    name: "Ledger",
    note: "Cool mist, deep slate, violet actions",
    look: {
      surface: "mist",
      ink: "slate",
      accent: "violet",
      font: "standard",
      sidebar: false,
      background: "navy",
    },
  },
  {
    id: "workbench",
    name: "Workbench",
    note: "Crisp greys, green actions",
    look: {
      surface: "slate",
      ink: "black",
      accent: "greenblue",
      font: "inter",
      sidebar: false,
      background: "slate",
    },
  },
  {
    id: "arctic",
    name: "Arctic",
    note: "Soft polar blues",
    look: {
      surface: "arctic",
      ink: "polar",
      accent: "frost",
      font: "standard",
      sidebar: false,
      background: "slate",
    },
  },
  {
    id: "editorial",
    name: "Editorial",
    note: "Cream pages, a serif face",
    look: {
      surface: "cream",
      ink: "black",
      accent: "teal",
      font: "lora",
      sidebar: false,
      background: "cream",
    },
  },
  {
    id: "clear",
    name: "Easy to read",
    note: "Highest contrast, the clearest letters",
    look: {
      surface: "paper",
      ink: "black",
      accent: "blue",
      font: "atkinson",
      sidebar: false,
      background: "white",
    },
  },
  {
    id: "aurora",
    name: "Aurora",
    note: "The moving QuantumLoop gradient",
    look: {
      surface: "standard",
      ink: "standard",
      accent: "standard",
      font: "standard",
      sidebar: true,
      background: "quantumloop",
    },
  },
  {
    id: "midnight",
    name: "Midnight",
    note: "Blue-violet, at its best in dark",
    look: {
      surface: "night",
      ink: "polar",
      accent: "violet",
      font: "inter",
      sidebar: true,
      background: "dark-mode",
    },
  },
  {
    id: "mulberry",
    name: "Mulberry",
    note: "A deep plum sidebar, green actions",
    look: {
      surface: "paper",
      ink: "black",
      accent: "green",
      font: "standard",
      sidebar: true,
      background: "plum",
    },
  },
  {
    id: "ocean",
    name: "Ocean",
    note: "Sky blue with a deep-sea sidebar",
    look: {
      surface: "sky",
      ink: "blue",
      accent: "blue",
      font: "standard",
      sidebar: true,
      background: "ocean",
    },
  },
  {
    id: "forest",
    name: "Forest",
    note: "Mint and pine, rounded letters",
    look: {
      surface: "mint",
      ink: "green",
      accent: "green",
      font: "nunito",
      sidebar: true,
      background: "forest",
    },
  },
  {
    id: "sunset",
    name: "Sunset",
    note: "Cream and terracotta",
    look: {
      surface: "cream",
      ink: "brown",
      accent: "orange",
      font: "open-sans",
      sidebar: true,
      background: "terracotta",
    },
  },
  {
    id: "rose",
    name: "Rose",
    note: "Blush with a maroon sidebar",
    look: {
      surface: "blush",
      ink: "plum",
      accent: "rose",
      font: "poppins",
      sidebar: true,
      background: "maroon",
    },
  },
  {
    id: "lavender",
    name: "Lavender",
    note: "Soft purple with an indigo sidebar",
    look: {
      surface: "lavender",
      ink: "plum",
      accent: "purple",
      font: "nunito",
      sidebar: true,
      background: "indigo",
    },
  },
];

/** The standard palest text is too pale on any other background, so there it is a little stronger. */
export const FAINT_ON_TINT = { light: "#586782", dark: "#9a9da5" } as const;

const pick = <T extends { id: string }>(list: T[], id: unknown): T =>
  list.find((x) => x.id === id) ?? list[0]!;

/** Whatever was saved, as choices that exist now. Anything unknown goes back to standard. */
export function cleanAppearance(raw: unknown): Appearance {
  const a = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof Appearance, unknown>>;
  return {
    surface: pick(SURFACES, a.surface).id,
    ink: pick(INKS, a.ink).id,
    accent: pick(ACCENTS, a.accent).id,
    font: pick(FONTS, a.font).id,
    sidebar: typeof a.sidebar === "boolean" ? a.sidebar : STANDARD.sidebar,
    background:
      typeof a.background === "string" && /^[a-z0-9-]{1,40}$/.test(a.background)
        ? a.background
        : STANDARD.background,
  };
}

export const surfaceOf = (a: Appearance) => pick(SURFACES, a.surface);
export const inkOf = (a: Appearance) => pick(INKS, a.ink);
export const accentOf = (a: Appearance) => pick(ACCENTS, a.accent);
export const fontOf = (a: Appearance) => pick(FONTS, a.font);

/** The stylesheet for these choices: only what differs from globals.css, in both modes. */
export function appearanceCss(a: Appearance): string {
  const block = (mode: "light" | "dark") => {
    const out: string[] = [];
    if (a.surface !== "standard") {
      const s = surfaceOf(a).colors[mode];
      out.push(
        `--canvas:${s.canvas}`,
        `--panel:${s.panel}`,
        `--panel-tint:${s.tint}`,
        `--panel-raised:${s.raised}`,
        `--rail:${s.panel}`,
      );
    }
    if (a.ink !== "standard") {
      const i = inkOf(a).colors[mode];
      out.push(`--text:${i.text}`, `--text-soft:${i.soft}`, `--text-faint:${i.faint}`);
    }
    if (a.ink === "standard" && a.surface !== "standard") out.push(`--text-faint:${FAINT_ON_TINT[mode]}`);
    if (a.accent !== "standard") {
      const { fill, ink } = accentOf(a).colors[mode];
      out.push(
        `--primary:${fill}`,
        `--primary-hover:color-mix(in srgb,${fill} 84%,black)`,
        "--primary-ink:#ffffff",
        `--accent:${ink}`,
        `--accent-ink:${mode === "light" ? "#ffffff" : "#101318"}`,
        `--accent-soft:color-mix(in srgb,${ink} 12%,transparent)`,
        `--link:${ink}`,
        `--focus:${ink}`,
        `--brand-blue:${fill}`,
        `--nav-active-bg:color-mix(in srgb,${ink} 14%,transparent)`,
        `--nav-active-ink:${ink}`,
      );
    }
    if (a.font !== "standard" && mode === "light") out.push(`--app-font:${fontOf(a).stack}`);
    return out.join(";");
  };
  const [light, dark] = [block("light"), block("dark")];
  // More specific than globals.css, which is loaded after this.
  return `${light && `html:root{${light}}`}${dark && `html:root[data-theme="dark"]{${dark}}`}`;
}

/** Where a font comes from, or null for the one that is always there. */
export const fontUrl = (font: Font) =>
  font.google ? `https://fonts.googleapis.com/css2?family=${font.google}&display=swap` : null;
