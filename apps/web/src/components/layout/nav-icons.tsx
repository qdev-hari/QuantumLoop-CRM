// The navigation icons from the Flask app (templates/_navigation.html), drawn the same way:
// 24-unit paths, stroked at 1.65 with round caps and joins.
import { cn } from "@/lib/utils";

export const GLYPHS = {
  workspace: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  calendar: "M3 5h18v16H3z M3 10h18 M7 3v4 M17 3v4 M7 14h3 M14 14h3",
  mail: "M3 5h18v14H3z M3 7l9 6 9-6",
  chat: "M4 4h16v12H10l-5 4v-4H4z M7 8h10 M7 12h6",
  sales: "M3 4h18l-7 8v6l-4 2v-8z",
  billing: "M3 6h18v13H3z M3 10h18 M6 15h4",
  admin: "M12 3l8 3v5c0 5-4 8-8 10-4-2-8-5-8-10V6z M9 12l2 2 4-4",
  dashboard: "M3 4h18v16H3z M3 9h18 M9 9v11",
  projects: "M3 7h7l2 2h9v10H3z M3 7V5h7l2 2",
  tasks: "M9 5h11 M9 12h11 M9 19h11 M2 5l1 1 3-3 M2 12l1 1 3-3 M2 19l1 1 3-3",
  list: "M8 6h13 M8 12h13 M8 18h13 M3 6h.5 M3 12h.5 M3 18h.5",
  kanban: "M3 4h18v16H3z M9 4v16 M15 4v16 M5 8h2 M11 8h2 M17 8h2",
  companies: "M3 21h18 M5 21V5l9-2v18 M14 10h5v11 M8 8h3 M8 12h3 M8 16h3",
  pin: "M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0z M14 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0z",
  invoices: "M5 3h14v18l-3-2-4 2-4-2-3 2z M8 8h8 M8 12h8",
  settings:
    "M3 7h9 M16 7h5 M3 17h3 M10 17h11 M16 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0z M10 17a2 2 0 1 1-4 0 2 2 0 0 1 4 0z",
  users: "M14 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0z M3 20v-2c0-3 3-5 8-5s8 2 8 5v2 M16 5c4 0 5 6 1 7",
  logs: "M4 5h16v14H4z M7 12h2l2-4 2 8 2-4h2",
  collapse: "M3 4h18v16H3z M9 4v16 M16 9l-3 3 3 3",
  expand: "M3 4h18v16H3z M9 4v16 M13 9l3 3-3 3",
  theme: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M12 3v18a9 9 0 0 0 0-18z",
  logout: "M10 4H4v16h6 M9 12h12 M17 8l4 4-4 4",
  search: "M11 18a7 7 0 1 1 0-14 7 7 0 0 1 0 14z M20 20l-4-4",
  bell: "M6 16V11a6 6 0 1 1 12 0v5l2 2H4z M10 20a2 2 0 0 0 4 0",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M12 7v5l3 2",
  team: "M3 7h18v13H3z M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2 M3 13h18",
} as const;

export type Glyph = keyof typeof GLYPHS;

export function NavIcon({ name, className }: { name: Glyph; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      className={cn("size-[18px] shrink-0", className)}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={GLYPHS[name]} />
    </svg>
  );
}

/** The QuantumLoop mark used at the top of the rail. */
export function RailMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 1362.450 872.950"
      aria-hidden="true"
      focusable="false"
      className={cn("h-auto w-[34px]", className)}
    >
      <path
        className="fill-[#272e54] dark:fill-[#dfe5ff] inkl:fill-white inkd:fill-[#272e54]"
        d="M470.95,134.46c49.760-21.48,97.42-46.09,152.95-50.81,141.95-11.52,246.71,36.670,333.130,145.61,142.470,180.18,262.940,391.270,403.320,574.6l2.1,16.76c-20.43,5.24-37.19,18.33-56.57,25.67-33.52,13.09-78.57,23.57-114.19,25.67-16.76,1.05-40.86,1.57-57.09,0-93.23-9.95-181.75-68.62-243.04-135.14"
      />
      <path
        fill="#e31e23"
        d="M891.56,737.35c-172.85,104.23-382.37,53.43-494.98-108.95L.07,63.23C-3.08,42.28,104.3,9.8,123.68,6.14c131.47-24.62,264.51,26.19,347.8,128.33l420.08,602.88h0Z"
      />
    </svg>
  );
}

/** The QuantumLoop name, at the top of the menu. */
export function QuantumLogo() {
  return (
    <>
      <img
        src="/logo.svg"
        alt="Quantum"
        className="h-auto w-[104px] max-w-[65%] dark:hidden inkl:hidden inkd:block"
      />
      <img
        src="/logo-light.svg"
        alt="Quantum"
        className="hidden h-auto w-[104px] max-w-[65%] dark:block inkl:block inkd:hidden"
      />
    </>
  );
}
