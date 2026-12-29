import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { Bell, MessageSquare, Video } from "lucide-react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useMe } from "@/lib/auth";
import { attending, playChime, requestDesktop, showDesktop, unlockSound } from "@/lib/notify";
import { onLive } from "@/lib/realtime";

const ASKED_KEY = "live-desktop-asked";

/**
 * Toasts for new chat messages and notifications (SPEC 13.4): never for the state at page load,
 * no chat toast for the conversation already open, and a desktop notification instead of a toast
 * when the window is not being attended (another tab or app in front) and permission was granted.
 * Each one also plays the notification chime unless the user muted it.
 */
export function LiveToasts() {
  const me = useMe();
  const myId = useRef(me.id);
  myId.current = me.id;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const path = useRef(pathname);
  path.current = pathname;
  const ready = useRef(false);

  useEffect(() => {
    const lock = unlockSound();
    const t = window.setTimeout(() => {
      ready.current = true;
    }, 1500);
    const off = onLive((msg) => {
      // A meeting made, moved or cancelled by someone else: the Reminders page shows it at once.
      if (msg.type === "notification" && msg.note.kind?.startsWith("meeting_"))
        qc.invalidateQueries({ queryKey: ["meetings"] });
      if (!ready.current) return;
      if (msg.type === "chat.message") {
        if (msg.message.senderId === myId.current) return; // my own message, echoed to my other tabs
        const groupId = msg.message.groupId;
        if (path.current === (groupId ? `/chat/group/${groupId}` : `/chat/${msg.message.senderId}`)) return;
        const open = () =>
          groupId
            ? navigate({ to: "/chat/group/$groupId", params: { groupId: String(groupId) } })
            : navigate({ to: "/chat/$peerId", params: { peerId: String(msg.message.senderId) } });
        const from = groupId ? `${msg.senderName} in ${msg.groupName ?? "a group"}` : msg.senderName;
        const text = msg.message.body.slice(0, 140) || "Sent an attachment";
        const tag = `chat-${msg.message.id}`;
        playChime(tag);
        if (!attending() && showDesktop(from, { body: text, tag }, open)) return;
        toast(from, {
          description: text,
          icon: <MessageSquare className="size-4" />,
          duration: 7000,
          action: { label: "Reply", onClick: open },
        });
        offerDesktop();
      } else if (msg.type === "notification") {
        const n = msg.note;
        const open = () => {
          if (n.lead) navigate({ to: "/leads/$id", params: { id: String(n.lead) } });
          else if (n.task) navigate({ to: "/tasks/$id", params: { id: String(n.task) } });
          else if (n.case) navigate({ to: "/cases/$id", params: { id: String(n.case) } });
          else if (n.renewal) navigate({ to: "/renewals/$id", params: { id: String(n.renewal) } });
          else if (n.meeting) navigate({ to: "/reminders", search: { meeting: n.meeting } });
          else if (n.kind?.startsWith("meeting_")) navigate({ to: "/reminders" });
          else if (["attendance_wfh", "attendance_request", "attendance_missing"].includes(n.kind ?? ""))
            navigate({ to: "/attendance/team", search: { tab: "approvals" } });
          else if (n.kind?.startsWith("attendance")) navigate({ to: "/attendance" });
          else if (n.kind === "recovery_digest") navigate({ to: "/cases/daily", search: { tab: "team" } });
          else if (n.kind === "recovery_reminder") navigate({ to: "/cases/daily" });
          else if (n.kind?.startsWith("case_")) navigate({ to: "/cases" });
          else if (n.kind === "help_reply") navigate({ to: "/help" });
          else if (n.kind === "billing") navigate({ to: "/customize", search: { tab: "company" } });
          else if (n.kind === "teamwork_digest") navigate({ to: "/team-work", search: { tab: "digest" } });
          else if (n.kind === "teamwork_reminder") navigate({ to: "/team-work", search: { tab: "day" } });
        };
        const canOpen = Boolean(
          n.lead ||
            n.task ||
            n.case ||
            n.renewal ||
            n.kind?.startsWith("meeting_") ||
            n.kind?.startsWith("attendance") ||
            n.kind?.startsWith("teamwork") ||
            n.kind?.startsWith("recovery") ||
            n.kind === "help_reply" ||
            n.kind === "billing",
        );
        const tag = `note-${n.id}`;
        playChime(tag);
        if (!attending() && showDesktop(n.title, { body: n.body ?? undefined, tag }, open)) return;
        // About to start, or started by someone: one press joins. The server sends the browser on
        // to the Google Meet link, which the notice itself does not carry.
        const join =
          n.meeting && (n.kind === "meeting_soon" || n.kind === "meeting_started")
            ? () => void window.open(`/api/meetings/${n.meeting}/join`, "_blank", "noopener")
            : null;
        toast(n.title, {
          description: n.body ?? undefined,
          icon: join ? <Video className="size-4" /> : <Bell className="size-4" />,
          duration: join ? 20_000 : 7000,
          action: join
            ? { label: "Join", onClick: join }
            : canOpen
              ? { label: "Open", onClick: open }
              : undefined,
        });
        offerDesktop();
      }
    });
    return () => {
      window.clearTimeout(t);
      lock();
      off();
    };
  }, []);
  return null;
}

/** A one-time offer to turn on desktop notifications. */
function offerDesktop() {
  if (!("Notification" in window) || Notification.permission !== "default") return;
  try {
    if (localStorage.getItem(ASKED_KEY)) return;
    localStorage.setItem(ASKED_KEY, "1");
  } catch {
    return;
  }
  toast("Get desktop notifications?", {
    description: "See new messages and task updates when this tab is in the background.",
    duration: 12000,
    action: { label: "Turn on", onClick: () => void requestDesktop() },
  });
}
