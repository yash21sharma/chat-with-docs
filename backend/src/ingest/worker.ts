import fs from "node:fs/promises";
import pgvector from "pgvector";
import { pool, withTx } from "../db/pool.js";
import { removeFile } from "../storage.js";
import { embedPassages } from "../rag/embed.js";
import { chunkBlocks } from "./chunk.js";
import { detectType, parseDocument } from "./parse.js";

/**
 * Background ingestion. Runs in-process with concurrency 1: embedding is CPU-bound,
 * so running several at once only makes each slower and starves chat requests.
 * State lives in Postgres (document_versions.status), so a restart re-queues unfinished work.
 */
const queue: string[] = [];
let running = false;

export function enqueue(versionId: string): void {
  if (!queue.includes(versionId)) queue.push(versionId);
  void drain();
}

export async function resumePending(): Promise<void> {
  const res = await pool.query(
    "SELECT id FROM document_versions WHERE status IN ('queued','processing') AND storage_path IS NOT NULL ORDER BY created_at",
  );
  for (const row of res.rows) enqueue(row.id);
}

/** Resolves once the queue is empty. Used by tests. */
export async function idle(): Promise<void> {
  while (running || queue.length) await new Promise((r) => setTimeout(r, 50));
}

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const id = queue.shift()!;
      try {
        await processVersion(id);
      } catch (err) {
        console.error(`ingest ${id} failed`, err);
        const message = err instanceof Error ? err.message : String(err);
        await pool
          .query("UPDATE document_versions SET status='failed', error=$2 WHERE id=$1 AND status <> 'superseded'", [
            id,
            friendlyError(message),
          ])
          .catch(() => {});
      }
    }
  } finally {
    running = false;
  }
}

function friendlyError(message: string): string {
  if (/ENOENT/.test(message)) return "The server restarted before this file finished processing. Upload it again.";
  if (/password/i.test(message)) return "This PDF is password-protected. Remove the password and upload it again.";
  if (/Invalid PDF|InvalidPDF|bad XRef/i.test(message)) return "This file looks damaged and couldn't be read.";
  return "Processing failed. Try uploading the file again.";
}

export async function processVersion(versionId: string): Promise<void> {
  const res = await pool.query(
    `SELECT v.*, d.title FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id = $1`,
    [versionId],
  );
  const v = res.rows[0];
  if (!v || !v.storage_path) return; // deleted while queued
  await pool.query("UPDATE document_versions SET status='processing', error=NULL WHERE id=$1", [versionId]);

  const data = await fs.readFile(v.storage_path);
  const kind = detectType(v.filename, data);
  if (!kind) throw new Error("unsupported type");
  const parsed = await parseDocument(kind, data);
  const chunks = chunkBlocks(parsed.blocks);

  if (chunks.length === 0) {
    await pool.query("UPDATE document_versions SET status='failed', error=$2, page_count=$3, warnings=$4 WHERE id=$1", [
      versionId,
      parsed.warnings[0] ?? "No readable text found in this file.",
      parsed.pageCount,
      JSON.stringify(parsed.warnings),
    ]);
    return;
  }

  // The title and section heading go into the embedded text (not the stored content) so a
  // chunk like "Pro | $49 | 10" is still findable by "pricing plans in the sales deck".
  const embeddings = await embedPassages(
    chunks.map((c) => [v.title, c.heading].filter(Boolean).join(" — ") + "\n" + c.content),
  );

  const filesToRemove: string[] = [];
  await withTx(async (client) => {
    // Lock the document row: serialises against delete and against another version finishing.
    const doc = await client.query("SELECT d.id, d.current_version_id, cv.version_no AS current_no FROM documents d LEFT JOIN document_versions cv ON cv.id = d.current_version_id WHERE d.id=$1 FOR UPDATE OF d", [v.document_id]);
    const stillThere = await client.query("SELECT 1 FROM document_versions WHERE id=$1", [versionId]);
    if (!doc.rows[0] || !stillThere.rows[0]) return; // deleted mid-processing

    const currentNo: number | null = doc.rows[0].current_no;
    if (currentNo !== null && currentNo > v.version_no) {
      // A newer version already finished first; this one is obsolete before it was ever used.
      await client.query("UPDATE document_versions SET status='superseded', storage_path=NULL WHERE id=$1", [versionId]);
      filesToRemove.push(v.storage_path);
      return;
    }

    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      await client.query(
        `INSERT INTO chunks (user_id, document_id, version_id, ordinal, page_start, page_end, kind, heading, content, embedding)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [v.user_id, v.document_id, versionId, c.ordinal, c.pageStart, c.pageEnd, c.kind, c.heading, c.content, pgvector.toSql(embeddings[i])],
      );
    }
    await client.query(
      "UPDATE document_versions SET status='ready', ready_at=now(), page_count=$2, chunk_count=$3, warnings=$4 WHERE id=$1",
      [versionId, parsed.pageCount, chunks.length, JSON.stringify(parsed.warnings)],
    );
    // Switch the document to this version in the same transaction, so there is no moment
    // where both versions (or neither) are searchable.
    await client.query("UPDATE documents SET current_version_id=$2, updated_at=now() WHERE id=$1", [v.document_id, versionId]);

    // Older versions: remove their chunks and file entirely. Answers can never come from them.
    const old = await client.query(
      "SELECT id, storage_path FROM document_versions WHERE document_id=$1 AND id<>$2 AND version_no < $3 AND status <> 'superseded'",
      [v.document_id, versionId, v.version_no],
    );
    for (const o of old.rows) {
      await client.query("DELETE FROM chunks WHERE version_id=$1", [o.id]);
      await client.query("UPDATE document_versions SET status='superseded', storage_path=NULL WHERE id=$1", [o.id]);
      if (o.storage_path) filesToRemove.push(o.storage_path);
    }
  });
  for (const p of filesToRemove) await removeFile(p);
}
