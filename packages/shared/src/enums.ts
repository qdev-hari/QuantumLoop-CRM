// Option lists, in display order. Ported from app.py L44-90 and the module sections (SPEC 1.3).

export const ROLES = ["telecaller", "field_sales", "manager"] as const;
export type Role = (typeof ROLES)[number];
export const ROLE_LABELS: Record<Role, string> = {
  telecaller: "Telecaller",
  field_sales: "Field Sales Executive",
  manager: "Customer Relations Manager",
};

export const STAGES = [
  "New",
  "Attempted",
  "Contacted",
  "Follow Up",
  "Interested",
  "Qualified",
  "Proposal Sent",
  "Negotiation",
  "Won",
  "Lost",
] as const;
export type Stage = (typeof STAGES)[number];

export const LOST_REASONS = [
  "No Budget",
  "Already Has Vendor",
  "No Requirement",
  "Wrong Contact",
  "No Response",
  "Competitor Won",
  "Other",
] as const;

export const SERVICES = [
  "Website Design",
  "Website Redesign",
  "Ecommerce",
  "SEO",
  "Google Ads",
  "Social Media Marketing",
  "Branding",
  "Graphic Designing",
  "ERP",
  "CRM",
  "Mobile App",
  "Custom Software",
  "Hardware Supply",
  "Cyber Security",
  "Server Services",
  "Networking",
  "Structured Cabling",
  "Cloud Services",
  "CCTV & Surveillance",
  "AMC",
  "Other",
] as const;

export const WEBSITE_STATUS = ["No Website", "Has Website", "Under Development"] as const;
export const WEBSITE_QUALITY = ["Excellent", "Good", "Average", "Poor", "Broken"] as const;
export const GOOGLE_PRESENCE = ["Excellent", "Average", "Poor", "Not Found"] as const;
export const SOCIAL_PRESENCE = ["Active", "Moderate", "Poor", "None"] as const;
export const DECISION_MAKER_OPTIONS = ["Yes", "No", "Unknown"] as const;
export const INTEREST_LEVELS = ["Hot", "Warm", "Cold"] as const;
export const PRIORITIES = ["High", "Medium", "Low"] as const;
export const BUDGET_RANGES = ["Under 25k", "25k-50k", "50k-1L", "1L-2L", "2L-5L", "5L+"] as const;
export const COMPANY_STATUSES = ["Prospect", "Customer", "Inactive"] as const;
export const CALL_OUTCOMES = [
  "Answered",
  "No answer",
  "Callback requested",
  "Not interested",
  "Wrong number",
] as const;

export const PROJECT_STATUSES = [
  "Planning",
  "In Progress",
  "On Hold",
  "Client Review",
  "Completed",
  "Cancelled",
] as const;
/** Suggestions: a project may also carry a custom type or deliverable typed by hand. */
export const PROJECT_TYPES = ["Website", "Software", "Branding"] as const;
export const PROJECT_DELIVERABLES = [
  "Website Development",
  "Software Development",
  "Logo Design",
  "Branding",
  "Hosting",
  "Domain Linking",
  "Deployment",
] as const;
export const PROJECT_OPTION_MAX_LENGTH = 60;
export const PROJECT_DELIVERABLES_MAX = 20;

export const VISIT_STATUSES = [
  "scheduled",
  "checked_in",
  "review_pending",
  "completed",
  "needs_correction",
] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];
export const VISIT_STATUS_LABELS: Record<VisitStatus, string> = {
  scheduled: "Upcoming",
  checked_in: "In progress",
  review_pending: "Review pending",
  completed: "Completed",
  needs_correction: "Needs correction",
};
export const VISIT_OUTCOMES = [
  "Interested",
  "Follow-up Required",
  "Proposal Requested",
  "Not Interested",
  "No Decision",
  "Contact Unavailable",
  "Other",
] as const;
export const NO_CARD_REASONS = ["No card available", "Forgot to ask", "Contact declined", "Other"] as const;
export const LOCATION_STATUSES = ["captured", "denied", "unavailable", "unsupported", "error"] as const;
export const FIELD_WORK_AUTO_END = "18:30";

export const INVOICE_STATES = [
  "Andhra Pradesh",
  "Arunachal Pradesh",
  "Assam",
  "Bihar",
  "Chhattisgarh",
  "Goa",
  "Gujarat",
  "Haryana",
  "Himachal Pradesh",
  "Jharkhand",
  "Karnataka",
  "Kerala",
  "Madhya Pradesh",
  "Maharashtra",
  "Manipur",
  "Meghalaya",
  "Mizoram",
  "Nagaland",
  "Odisha",
  "Punjab",
  "Rajasthan",
  "Sikkim",
  "Tamil Nadu",
  "Telangana",
  "Tripura",
  "Uttar Pradesh",
  "Uttarakhand",
  "West Bengal",
  "Andaman and Nicobar Islands",
  "Chandigarh",
  "Dadra and Nagar Haveli and Daman and Diu",
  "Delhi",
  "Jammu and Kashmir",
  "Ladakh",
  "Lakshadweep",
  "Puducherry",
  "Outside India",
] as const;

export const TASK_STATUSES = [
  "To Do",
  "Planning",
  "In Progress",
  "At Risk",
  "Update Required",
  "On Hold",
  "Complete",
  "Unsuccessful",
  "Cancelled",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ["Urgent", "High", "Normal", "Low"] as const;
export const TASK_REPEATS = ["daily", "weekly", "monthly"] as const;
export const TASK_REPEAT_WORDS: Record<(typeof TASK_REPEATS)[number], string> = {
  daily: "day",
  weekly: "week",
  monthly: "month",
};
export const TASK_FILE_TYPES = [
  "png",
  "jpg",
  "jpeg",
  "webp",
  "gif",
  "pdf",
  "xls",
  "xlsx",
  "csv",
  "ppt",
  "pptx",
  "doc",
  "docx",
  "txt",
] as const;
export const TASK_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const TASK_FILE_MAX_PER_TASK = 30;

export const REMINDER_UNITS = ["day", "week", "month", "year"] as const;
export const REMINDER_PRESETS = ["", "daily", "weekdays", "weekly", "monthly", "yearly", "custom"] as const;

export const NOTIFICATION_KINDS = [
  "task_assigned",
  "task_comment",
  "task_due_soon",
  "task_due",
  "task_overdue",
  "lead_followup",
] as const;

/** Match a value to a list case-insensitively; returns the listed spelling or "". */
export function matchOption<T extends readonly string[]>(list: T, value: unknown): T[number] | "" {
  const v = String(value ?? "")
    .trim()
    .toLowerCase();
  if (!v) return "";
  return list.find((o) => o.toLowerCase() === v) ?? "";
}

/** The first two digits of a GSTIN say which state it was registered in. */
const GST_STATE_CODES: Record<string, (typeof INVOICE_STATES)[number]> = {
  "01": "Jammu and Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "25": "Dadra and Nagar Haveli and Daman and Diu",
  "26": "Dadra and Nagar Haveli and Daman and Diu",
  "27": "Maharashtra",
  "28": "Andhra Pradesh", // registrations from before the state was divided
  "29": "Karnataka",
  "30": "Goa",
  "31": "Lakshadweep",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "34": "Puducherry",
  "35": "Andaman and Nicobar Islands",
  "36": "Telangana",
  "37": "Andhra Pradesh",
  "38": "Ladakh",
};
/** The state a GSTIN belongs to, or "" when it is empty or its first two digits are no state's. */
export const stateOfGstin = (gstin: string | null | undefined): string =>
  GST_STATE_CODES[(gstin ?? "").trim().slice(0, 2)] ?? "";

/**
 * Does a sale cross a state line? Then it carries IGST; within the seller's own state it carries
 * CGST + SGST. With no shipping state, or a seller whose own state is not known, it is taken as within.
 */
export const isInterState = (shipState: string, homeState: string) =>
  shipState.trim() !== "" &&
  homeState.trim() !== "" &&
  shipState.trim().toLowerCase() !== homeState.trim().toLowerCase();

/** The listed spelling of a state; `keep` lets a record hold an old value typed before the list existed. */
export function matchState(value: unknown, keep = ""): string {
  const v = String(value ?? "").trim();
  const listed = matchOption(INVOICE_STATES, v);
  if (listed) return listed;
  return v && v === keep.trim() ? v : "";
}
