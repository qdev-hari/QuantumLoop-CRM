// Live camera capture for visit evidence (SPEC 8.4). Rear camera through getUserMedia, drawn to a
// canvas at most 1600 px wide, saved as a JPEG (quality 0.85). There is deliberately no file
// picker: evidence must come from the camera.
import { Camera, CameraOff, Check, Loader2, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, quick } from "@/components/motion";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/display";
import { cn } from "@/lib/utils";

const MAX_WIDTH = 1600;
const QUALITY = 0.85;

// Only one camera stream at a time: phones often refuse a second one.
let stopOther: (() => void) | null = null;

type State = "idle" | "starting" | "live" | "captured" | "error";

function cameraError(err: unknown) {
  const name = err instanceof DOMException ? err.name : "";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "Camera permission was denied. Allow camera access for this site in your browser settings, then try again.";
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return "No camera was found on this device.";
  if (name === "NotReadableError" || name === "AbortError")
    return "The camera is busy in another app. Close it and try again.";
  return "The camera could not be opened. Use the app over HTTPS (or localhost) and allow camera access.";
}

export function CameraCapture({
  label,
  hint,
  required,
  value,
  onChange,
  saved,
  front,
}: {
  label: string;
  hint?: string;
  required?: boolean;
  value: Blob | null;
  onChange: (photo: Blob | null) => void;
  /** A photo of this kind is already saved for the visit. */
  saved?: boolean;
  /** The camera facing the person, for a selfie. */
  front?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [state, setState] = useState<State>(value ? "captured" : "idle");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<string | null>(null);

  const stop = useCallback(() => {
    for (const t of streamRef.current?.getTracks() ?? []) t.stop();
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }, []);

  // Preview URL for the captured blob.
  useEffect(() => {
    if (!value) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(value);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [value]);

  // Release the camera when the component goes away or the page is hidden.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden" && streamRef.current) {
        stop();
        setState((s) => (s === "live" || s === "starting" ? (value ? "captured" : "idle") : s));
      }
    };
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      stop();
    };
  }, [stop, value]);

  const open = async () => {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setState("error");
      setError("This browser can't open the camera. Use Chrome or Safari over HTTPS (or localhost).");
      return;
    }
    stopOther?.();
    stop();
    setState("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: front ? "user" : "environment" } },
        audio: false,
      });
      streamRef.current = stream;
      stopOther = () => {
        stop();
        setState((s) => (s === "live" ? (value ? "captured" : "idle") : s));
      };
      const video = videoRef.current;
      if (!video) {
        stop();
        return;
      }
      video.srcObject = stream;
      await video.play();
      setState("live");
    } catch (err) {
      stop();
      setState("error");
      setError(cameraError(err));
    }
  };

  const capture = () => {
    const video = videoRef.current;
    if (!video?.videoWidth) return;
    const scale = Math.min(1, MAX_WIDTH / video.videoWidth);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob(
      (blob) => {
        stop();
        if (!blob) {
          setState("error");
          setError("The photo could not be captured. Try again.");
          return;
        }
        onChange(blob);
        setState("captured");
      },
      "image/jpeg",
      QUALITY,
    );
  };

  const showVideo = state === "live" || state === "starting";

  return (
    <div className="grid min-w-0 gap-2.5 rounded-panel border border-line bg-panel-tint p-3 sm:p-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <h3 className="text-[14px] font-bold">
          {label}
          {required && (
            <span className="text-danger" aria-hidden>
              {" "}
              *
            </span>
          )}
        </h3>
        {value ? (
          <Badge tone="success">
            <Check className="size-3.5" /> Captured
          </Badge>
        ) : saved ? (
          <Badge tone="success">Saved earlier</Badge>
        ) : null}
      </div>
      {hint && <p className="text-[12.5px] text-soft">{hint}</p>}

      <div
        className={cn(
          "relative overflow-hidden rounded-control bg-black",
          !showVideo && !preview && "hidden",
        )}
      >
        <video
          ref={videoRef}
          playsInline
          muted
          aria-label={`${label} camera preview`}
          className={cn("block aspect-[4/3] w-full object-cover", !showVideo && "hidden")}
        />
        {state === "starting" && (
          <div className="absolute inset-0 grid place-items-center text-white">
            <Loader2 className="size-7 animate-spin" aria-hidden />
            <span className="sr-only">Opening camera…</span>
          </div>
        )}
        <AnimatePresence initial={false}>
          {!showVideo && preview && (
            <motion.img
              key={preview}
              src={preview}
              alt={`${label}, captured`}
              className="block aspect-[4/3] w-full object-cover"
              initial={{ opacity: 0, scale: 1.02 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={quick}
            />
          )}
        </AnimatePresence>
      </div>

      {error && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-control bg-danger-soft px-3 py-2 text-[13px] font-semibold text-danger"
        >
          <CameraOff className="mt-0.5 size-4 shrink-0" aria-hidden /> {error}
        </p>
      )}

      <div className="flex flex-wrap gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
        {state === "live" ? (
          <>
            <Button size="lg" onClick={capture}>
              <Camera /> Capture
            </Button>
            <Button
              size="lg"
              variant="secondary"
              onClick={() => {
                stop();
                setState(value ? "captured" : "idle");
              }}
            >
              Cancel
            </Button>
          </>
        ) : (
          <Button
            size="lg"
            variant={value ? "secondary" : "primary"}
            onClick={open}
            loading={state === "starting"}
          >
            {value ? <RotateCcw /> : <Camera />}
            {value ? "Retake photo" : state === "error" ? "Try the camera again" : "Open camera"}
          </Button>
        )}
        {value && state !== "live" && (
          <Button size="lg" variant="ghost" onClick={() => onChange(null)}>
            Discard
          </Button>
        )}
      </div>
    </div>
  );
}
