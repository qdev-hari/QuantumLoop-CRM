import { ChevronLeft, ChevronRight, ImageOff } from "lucide-react";
import { useState } from "react";
import { AnimatePresence, motion, quick } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Panel, PanelHeader } from "@/components/ui/display";
import { formatDateTime } from "@/lib/utils";
import { photoUrl, type VisitPhoto } from "./api";

const typeLabel = (t: string) =>
  t === "visiting_card" ? "Visiting card" : t === "office" ? "Office" : t.replace(/_/g, " ");

/** Thumbnails that open a lightbox with previous/next (arrow keys work too). */
export function PhotoGallery({ photos }: { photos: VisitPhoto[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const current = open !== null ? photos[open] : null;
  const step = (d: number) => setOpen((i) => (i === null ? i : (i + d + photos.length) % photos.length));

  return (
    <Panel>
      <PanelHeader
        title="Photos"
        actions={<span className="tabular text-[13px] font-semibold text-soft">{photos.length}</span>}
      />
      {photos.length === 0 ? (
        <p className="flex items-center gap-2 px-4 py-6 text-[13.5px] text-faint">
          <ImageOff className="size-4" aria-hidden /> No photos have been captured for this visit yet.
        </p>
      ) : (
        <ul className="grid grid-cols-[repeat(2,minmax(0,1fr))] gap-3 p-4 sm:grid-cols-[repeat(3,minmax(0,1fr))] lg:grid-cols-[repeat(2,minmax(0,1fr))]">
          {photos.map((p, i) => (
            <li key={p.id} className="min-w-0">
              <button
                type="button"
                onClick={() => setOpen(i)}
                className="group block w-full min-w-0 overflow-hidden rounded-control border border-line bg-panel-tint text-left transition-transform duration-150 active:scale-[0.98]"
              >
                <img
                  src={photoUrl(p.id)}
                  alt={`${typeLabel(p.photoType)} evidence, enlarge`}
                  loading="lazy"
                  className="block aspect-[4/3] w-full object-cover transition-transform duration-200 group-hover:scale-[1.03]"
                />
                <span className="block px-2.5 py-1.5">
                  <strong className="block truncate text-[13px]">{typeLabel(p.photoType)}</strong>
                  <small className="block truncate text-[11.5px] text-faint">
                    {formatDateTime(p.capturedAt)}
                  </small>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={open !== null} onOpenChange={(o) => !o && setOpen(null)}>
        {current && (
          <DialogContent
            size="xl"
            title={`${typeLabel(current.photoType)} · ${formatDateTime(current.capturedAt)}`}
            description={photos.length > 1 ? `Photo ${open! + 1} of ${photos.length}` : undefined}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight") step(1);
              if (e.key === "ArrowLeft") step(-1);
            }}
          >
            <div className="relative grid place-items-center">
              <AnimatePresence mode="wait" initial={false}>
                <motion.img
                  key={current.id}
                  src={photoUrl(current.id)}
                  alt={`${typeLabel(current.photoType)}, captured ${formatDateTime(current.capturedAt)}`}
                  className="max-h-[70dvh] w-auto max-w-full rounded-control object-contain"
                  initial={{ opacity: 0, scale: 0.98 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.98 }}
                  transition={quick}
                />
              </AnimatePresence>
              {photos.length > 1 && (
                <div className="mt-3 flex w-full justify-between gap-2">
                  <Button variant="secondary" size="lg" onClick={() => step(-1)} aria-label="Previous photo">
                    <ChevronLeft /> Previous
                  </Button>
                  <Button variant="secondary" size="lg" onClick={() => step(1)} aria-label="Next photo">
                    Next <ChevronRight />
                  </Button>
                </div>
              )}
            </div>
          </DialogContent>
        )}
      </Dialog>
    </Panel>
  );
}
