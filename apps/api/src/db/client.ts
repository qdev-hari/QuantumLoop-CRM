import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "../env";
import * as schema from "./schema";

export function createClient(url: string, max = 5) {
  const sql = postgres(url, {
    max,
    idle_timeout: 30,
    connect_timeout: 10,
    onnotice: () => {},
    // Dates come back as JS Date for timestamptz; date columns stay strings via the schema mode.
  });
  return { sql, db: drizzle(sql, { schema, casing: undefined }) };
}

const client = createClient(env.DATABASE_URL);
export const sql = client.sql;
export const db = client.db;
export type Db = typeof db;
/** A transaction handle or the root db: services accept either. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0] | Db;
export { schema };
