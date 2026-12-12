import pg from "pg";
import { config } from "../config.js";

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });

// Serverless Postgres (e.g. Neon) closes idle connections when it scales to zero. Without a
// listener, that error on an idle pooled client would crash the process; the pool simply
// opens a fresh connection on the next query.
pool.on("error", (err) => console.warn("idle database connection closed:", err.message));

export async function withTx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
