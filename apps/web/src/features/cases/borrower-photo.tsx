// A picture to recognise the borrower by. Added on the case or during a visit, by anyone working on it.
import { Camera, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { confirmAction } from "@/components/ui/confirm";
import { CompanyInitials } from "@/components/ui/display";
import { api, call, errorMessage, upload } from "@/lib/api";
import { queryClient } from "@/lib/query";

/** A phone's picture made small enough to send over a weak signal. */
async function smallJpeg(file: File, longest = 1000): Promise<Blob> {
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error("That picture could not be read. Choose another.");
  });
  const scale = Math.min(1, longest / Math.max(picture.width, picture.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(picture.width * scale));
  canvas.height = Math.max(1, Math.round(picture.height * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff"; // behind a see-through picture
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  return new Promise((done, failed) =>
    canvas.toBlob(
      (b) => (b ? done(b) : failed(new Error("The picture could not be prepared."))),
      "image/jpeg",
      0.85,
    ),
  );
}

export function BorrowerPhoto({
  caseId,
  name,
  photo,
  canChange,
}: {
  caseId: number;
  name: string;
  /** Changes with every new picture, so an old one is never shown. */
  photo: string | null;
  canChange: boolean;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const act = async (work: () => Promise<{ message: string }>) => {
    setBusy(true);
    try {
      toast.success((await work()).message);
      await queryClient.invalidateQueries({ queryKey: ["cases"] });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const send = (picked: File | undefined) =>
    picked &&
    act(async () => {
      const form = new FormData();
      form.set("photo", await smallJpeg(picked), "borrower.jpg");
      return upload<{ message: string }>(`/cases/${caseId}/borrower-photo`, form);
    });
  const remove = async () => {
    const ok = await confirmAction({
      title: "Remove this photo?",
      description: "It is deleted for everyone.",
      confirmLabel: "Remove",
      danger: true,
    });
    if (ok)
      await act(() => call(api.cases[":id"]["borrower-photo"].$delete({ param: { id: String(caseId) } })));
  };
  const src = photo && `/api/cases/${caseId}/borrower-photo?v=${encodeURIComponent(photo)}`;
  return (
    <div className="flex min-w-0 items-center gap-3">
      {src ? (
        <a href={src} target="_blank" rel="noopener noreferrer" className="shrink-0" title="Open the photo">
          <img src={src} alt={name} className="size-20 rounded-control bg-field object-cover" />
        </a>
      ) : (
        <CompanyInitials name={name} large />
      )}
      <div className="grid min-w-0 flex-1 gap-1.5">
        <p className="break-words text-[15.5px] font-semibold">{name}</p>
        {canChange && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" loading={busy} onClick={() => file.current?.click()}>
              <Camera /> {src ? "Change photo" : "Add photo"}
            </Button>
            {src && (
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={busy}
                aria-label="Remove the photo"
                onClick={remove}
              >
                <Trash2 />
              </Button>
            )}
            <input
              ref={file}
              type="file"
              accept="image/*"
              className="hidden"
              aria-label="Photo of the borrower"
              onChange={(e) => {
                void send(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </div>
        )}
        {canChange && !src && (
          <p className="text-[12.5px] text-faint">
            Helps to recognise them at a visit. Ask before taking one.
          </p>
        )}
      </div>
    </div>
  );
}
