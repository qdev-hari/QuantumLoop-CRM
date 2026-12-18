// Single entry point, compiled into the release executable:
//   crm            start the server
//   crm migrate    create or update the control database and every company's database
//   crm create-admin <email> <name>   a super admin; also gives an existing one a new setup link
//   crm import <leads.db> <instance-dir> [--reset]
//   crm verify-import <leads.db> <instance-dir>
//   crm hash-password   print an argon2id hash for MANUAL_ADMIN_PASSWORD_HASH

export {};

const [command = "serve", ...rest] = process.argv.slice(2);

switch (command) {
  case "serve": {
    const { serve } = await import("./server");
    serve();
    break;
  }
  case "migrate": {
    const { migrateAll } = await import("./tenancy/provision");
    const failed = await migrateAll();
    if (failed.length) {
      console.error(`Migrations failed for: ${failed.join(", ")}`);
      process.exit(1);
    }
    console.log("Migrations applied.");
    process.exit(0);
    break;
  }
  case "create-admin": {
    const [email = "", ...name] = rest;
    const { inviteAdmin } = await import("./platform/admins");
    const { link } = await inviteAdmin(email, name.join(" "));
    console.log(
      `Open this link within 24 hours to choose a password and add your authenticator app:\n${link}`,
    );
    process.exit(0);
    break;
  }
  case "import": {
    const { importSqlite } = await import("../scripts/import-lib");
    await importSqlite(rest);
    process.exit(0);
    break;
  }
  case "verify-import": {
    const { verifyImport } = await import("../scripts/import-lib");
    const ok = await verifyImport(rest);
    process.exit(ok ? 0 : 1);
    break;
  }
  case "hash-password": {
    process.stdout.write("New recovery password: ");
    const line = (await new Response(Bun.stdin.stream()).text()).split(/\r?\n/)[0] ?? "";
    if (line.length < 12) {
      console.error("\nUse at least 12 characters.");
      process.exit(1);
    }
    console.log(`\nMANUAL_ADMIN_PASSWORD_HASH=${await Bun.password.hash(line, { algorithm: "argon2id" })}`);
    process.exit(0);
    break;
  }
  default:
    console.error(`Unknown command: ${command}`);
    process.exit(1);
}
