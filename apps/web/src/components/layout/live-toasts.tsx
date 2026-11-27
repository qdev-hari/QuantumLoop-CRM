import { useNavigate, useRouterState } from "@tanstack/react-router";
import { Bell, MessageSquare } from "lucide-react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { useMe } from "@/lib/auth";
import { onLive } from "@/lib/realtime";

const ASKED_KEY = "live-desktop-asked";

function attending() {
  return document.visibilityState === "visible" && document.hasFocus();
}

/**
 * Toasts for new chat messages and notifications (SPEC 13.4): never for the state at page load,
 * no chat toast for the conversation already open, and a desktop notification instead of a toast
 * when the window is not being attended and permission was granted.
 */
export function LiveToasts() {
  const me = useMe();
  const myId = useRef(me.id);
  myId.current = me.id;
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const path = useRef(pathname);
  path.current = pathname;
  const ready = useRef(false);

  useEffect(() => {
    const t = window.setTimeout(() => {
      ready.current = true;
    }, 1500);
    const off = onLive((msg) => {
      if (!ready.current) return;
      if (msg.type === "chat.message") {
        if (msg.message.senderId === myId.current) return; // my own message, echoed to my other tabs
        if (path.current === `/chat/${msg.message.senderId}`) return;
        const open = () =>
          navigate({ to: "/chat/$peerId", params: { peerId: String(msg.message.senderId) } });
        if (!attending() && "Notification" in window && Notification.permission === "granted") {
          const n = new Notification(msg.senderName, {
            body: msg.message.body.slice(0, 140),
            tag: `chat-${msg.message.id}`,
          });
          n.onclick = () => {
            window.focus();
            open();
          };
          return;
        }
        toast(msg.senderName, {
          description: msg.message.body.slice(0, 140),
          icon: <MessageSquare className="size-4" />,
          duration: 7000,
          action: { label: "Reply", onClick: open },
        });
      } else if (msg.type === "notification") {
        const n = msg.note;
        const open = () => {
          if (n.lead) navigate({ to: "/leads/$id", params: { id: String(n.lead) } });
          else if (n.task) navigate({ to: "/tasks/$id", params: { id: String(n.task) } });
        };
        if (!attending() && "Notification" in window && Notification.permission === "granted") {
          const dn = new Notification(n.title, { body: n.body ?? undefined, tag: `note-${n.id}` });
          dn.onclick = () => {
            window.focus();
            open();
          };
          return;
        }
        toast(n.title, {
          description: n.body ?? undefined,
          icon: <Bell className="size-4" />,
          duration: 7000,
          action: n.lead || n.task ? { label: "Open", onClick: open } : undefined,
        });
        offerDesktop();
      }
    });
    return () => {
      window.clearTimeout(t);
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
    action: { label: "Turn on", onClick: () => Notification.requestPermission() },
  });
}
