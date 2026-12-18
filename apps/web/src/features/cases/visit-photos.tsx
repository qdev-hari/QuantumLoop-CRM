// Photos taken at a visit, as proof. From the camera only: there is deliberately no way to pick a file.
// Each is sent as soon as it is taken, and none can be added or removed once the visit is submitted.
import { MAX_VISIT_PHOTOS } from "@crm/shared/records";
import { RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { CameraCapture } from "@/features/field/camera-capture";
import { api, call, errorMessage, upload } from "@/lib/api";
import { queryClient } from "@/lib/query";
import { formatTime } from "@/lib/utils";

type Photo = { id: number; createdAt: string };
const refresh = () => queryClient.invalidateQueries({ queryKey: ["cases"] });

export function VisitPhotos({
  visitId,
  photos,
  onRemove,
}: {
  visitId: number;
  photos: Photo[];
  onRemove?: (id: number) => void;
}) {
  if (!photos.length) return null;
  return (
    <ul className="grid grid-cols-[repeat(3,minmax(0,1fr))] gap-2 sm:grid-cols-[repeat(4,minmax(0,1fr))]">
      {photos.map((p, i) => {
        const src = `/api/cases/visits/${visitId}/photos/${p.id}`;
        return (
          <li key={p.id} className="relative min-w-0">
            <a href={src} target="_blank" rel="noopener noreferrer" className="block">
              <img
                src={src}
                alt={`From the visit, ${i + 1} of ${photos.length}`}
                loading="lazy"
                className="aspect-square w-full rounded-control bg-field object-cover"
              />
              <span className="mt-0.5 block text-[12px] text-faint">{formatTime(p.createdAt)}</span>
            </a>
            {onRemove && (
              <Button
                size="icon-sm"
                variant="secondary"
                className="absolute top-1 right-1 bg-raised shadow-pop"
                aria-label={`Remove photo ${i + 1}`}
                onClick={() => onRemove(p.id)}
              >
                <Trash2 />
              </Button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function TakePhotos({
  visitId,
  photos,
  required,
}: {
  visitId: number;
  photos: Photo[];
  required: boolean;
}) {
  // Kept until it has been sent, so a lost connection does not lose the picture.
  const [waiting, setWaiting] = useState<Blob | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async (photo: Blob) => {
    setWaiting(photo);
    setBusy(true);
    try {
      const form = new FormData();
      form.set("photo", photo, "visit.jpg");
      const r = await upload<{ message: string }>(`/cases/visits/${visitId}/photos`, form);
      setWaiting(null);
      toast.success(r.message);
      await refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (photoId: number) => {
    try {
      const param = { id: String(visitId), photoId: String(photoId) };
      toast.success((await call(api.cases.visits[":id"].photos[":photoId"].$delete({ param }))).message);
    } catch (err) {
      toast.error(errorMessage(err));
    }
    refresh();
  };

  return (
    <div className="grid gap-2.5">
      <VisitPhotos visitId={visitId} photos={photos} onRemove={remove} />
      {waiting && (
        <Button size="lg" loading={busy} onClick={() => send(waiting)}>
          <RefreshCw /> {busy ? "Saving the photo…" : "Send the photo again"}
        </Button>
      )}
      {!waiting && photos.length < MAX_VISIT_PHOTOS && (
        <CameraCapture
          key={photos.length}
          label={photos.length ? "Another photo" : "Photo"}
          hint="The house, the door, or the papers shown. Ask before photographing a person."
          required={required && !photos.length}
          value={null}
          onChange={(photo) => photo && void send(photo)}
        />
      )}
    </div>
  );
}
