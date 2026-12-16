// Encrypts the Google refresh tokens kept in calendar_connections. Changing SESSION_SECRET means
// everyone reconnects Google Calendar (the same moment every session ends anyway).
import { sealer } from "../../lib/seal";

export const { seal, unseal } = sealer("quantumloop-crm/calendar-refresh-token");
