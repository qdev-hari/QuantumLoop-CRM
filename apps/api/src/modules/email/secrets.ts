// The SMTP password is kept encrypted with a key of its own.
import { sealer } from "../../lib/seal";

export const { seal, unseal } = sealer("quantumloop-crm/smtp-password");
