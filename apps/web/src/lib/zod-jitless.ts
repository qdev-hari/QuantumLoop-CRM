// Imported first in main.tsx. Zod checks whether it may compile code with `new Function`; the content
// security policy (apps/api/src/lib/security-headers.ts) refuses that, and the browser reports the
// refusal as a violation even though Zod catches it and carries on. Telling Zod up front skips the check.
import { z } from "zod";

z.config({ jitless: true });
