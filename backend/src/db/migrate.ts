import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pool } from "./pool.js";

const here = path.dirname(fileURLToPath(import.meta.url));

export async function migrate(): Promise<void> {
  // schema.sql sits next to this file in src/, and is copied next to it in dist/ by the build.
  const sql = await fs.readFile(path.join(here, "schema.sql"), "utf8");
  // Serialise concurrent boots (e.g. two API replicas) on an advisory lock.
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(4242)");
    await client.query(sql);
  } finally {
    await client.query("SELECT pg_advisory_unlock(4242)").catch(() => {});
    client.release();
  }
}
