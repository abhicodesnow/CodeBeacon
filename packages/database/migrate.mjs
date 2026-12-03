// Apply the SQL migrations in ./drizzle to DATABASE_URL.
//   pnpm --filter @codeBeacon/database db:migrate
// drizzle-kit 0.20 has no `migrate` command, so this uses drizzle-orm's
// migrator, which records applied migrations in drizzle.__drizzle_migrations.
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

// Pick up DATABASE_URL from the repository's root .env when it is not
// already set in the environment (Node 20.12+).
try {
  process.loadEnvFile(fileURLToPath(new URL("../../.env", import.meta.url)));
} catch {
  // No root .env: rely on the environment / default below.
}

const connectionString =
  process.env.DATABASE_URL || "postgres://postgres:password@localhost:5432/codebeacon";

const client = postgres(connectionString, { max: 1, onnotice: () => {} });
try {
  await migrate(drizzle(client), {
    migrationsFolder: fileURLToPath(new URL("./drizzle", import.meta.url)),
  });
  console.log("[CodeBeacon DB] Migrations applied.");
} catch (err) {
  console.error("[CodeBeacon DB] Migration failed:", err);
  process.exitCode = 1;
} finally {
  await client.end();
}
