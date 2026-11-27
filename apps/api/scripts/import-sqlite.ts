// bun scripts/import-sqlite.ts <path-to-leads.db> <path-to-instance-dir> [--reset]
// bun scripts/import-sqlite.ts --verify <path-to-leads.db> <path-to-instance-dir>
import { importSqlite, verifyImport } from "./import-lib";

const args = process.argv.slice(2);
if (args.includes("--verify")) {
  const ok = await verifyImport(args.filter((a) => a !== "--verify"));
  process.exit(ok ? 0 : 1);
}
await importSqlite(args);
process.exit(0);
