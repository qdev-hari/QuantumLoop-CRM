import { queryOptions } from "@tanstack/react-query";
import { api, call } from "@/lib/api";

const fetchMonth = (month: string) => call(api.meetings.$get({ query: { month } }));
const fetchMeeting = (id: number) => call(api.meetings[":id"].$get({ param: { id: String(id) } }));

export type MeetingItem = Awaited<ReturnType<typeof fetchMonth>>["items"][number];

export const MEETINGS_KEY = ["meetings"] as const;
/** The viewer's Google Meet meetings in a month ("YYYY-MM"). */
export const meetingsQuery = (month: string) =>
  queryOptions({ queryKey: ["meetings", month], queryFn: () => fetchMonth(month), staleTime: 20_000 });
export const meetingQuery = (id: number) =>
  queryOptions({ queryKey: ["meetings", "one", id], queryFn: () => fetchMeeting(id), staleTime: 0 });

export const LENGTHS = [15, 30, 45, 60, 90, 120] as const;
export function lengthLabel(minutes: number) {
  if (minutes < 60) return `${minutes} minutes`;
  const hours = minutes / 60;
  if (Number.isInteger(hours)) return hours === 1 ? "1 hour" : `${hours} hours`;
  return `${Math.floor(hours)} h ${minutes % 60} min`;
}

/** Conversation a meeting is started from: its people are invited and the link is posted there. */
export type MeetingChat = { kind: "user" | "group"; id: number };

/** What the dialog is open for. */
export type MeetingTarget =
  | {
      kind: "new";
      /** The day a scheduled meeting starts out on. */
      day?: string;
      title?: string;
      chat?: MeetingChat;
      /** Who the conversation is with, to show instead of a list to choose from. */
      withNames?: string[];
    }
  | { kind: "open"; id: number };
