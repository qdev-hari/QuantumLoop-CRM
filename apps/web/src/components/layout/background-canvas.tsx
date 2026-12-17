import { useEffect, useRef } from "react";
import { type Background, backgroundCss } from "@/lib/backgrounds";
import { cn } from "@/lib/utils";

/* Behind the sidebar (the chosen one) and on the sign-in pages (the standard one). Solid colours
   are plain CSS. Gradients are drawn by Neat (@firecms/neat, MIT + Commons Clause), which shows a
   small "NEAT" watermark in the corner unless the build has a licence key for the live domain
   (neat.rebase.pro): set VITE_NEAT_LICENSE_KEY when building the web app.

   Neat and the preset settings load only when a gradient is shown, and Neat stops drawing while
   the canvas is off screen or the tab is hidden. Until it starts (or without WebGL) a still CSS
   gradient of the same colours shows. */

const LICENSE_KEY: string | undefined = import.meta.env.VITE_NEAT_LICENSE_KEY || undefined;

function NeatCanvas({ id }: { id: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let gradient: { destroy(): void } | undefined;
    let cancelled = false;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    Promise.all([import("@firecms/neat"), import("@/lib/neat-presets")])
      .then(([{ NeatGradient }, { NEAT_PRESETS }]) => {
        const preset = NEAT_PRESETS[id];
        if (cancelled || !canvas.current || !preset) return;
        gradient = new NeatGradient({
          ...(preset as unknown as ConstructorParameters<typeof NeatGradient>[0]),
          ref: canvas.current,
          ...(still ? { speed: 0 } : {}),
          licenseKey: LICENSE_KEY,
        });
      })
      .catch(() => {
        // No WebGL, or the chunk failed to load: the CSS gradient underneath stays.
      });
    return () => {
      cancelled = true;
      gradient?.destroy();
    };
  }, [id]);
  return <canvas ref={canvas} className="block size-full" />;
}

export function BackgroundCanvas({ background, className }: { background: Background; className?: string }) {
  return (
    <div
      aria-hidden
      className={cn("pointer-events-none", className)}
      style={{ background: backgroundCss(background) }}
    >
      {background.kind === "gradient" && <NeatCanvas key={background.id} id={background.id} />}
    </div>
  );
}
