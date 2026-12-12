import pgvector from "pgvector";
import { pool } from "../db/pool.js";
import { embedQuery } from "./embed.js";

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  versionId: string;
  title: string;
  filename: string;
  versionNo: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  kind: string;
  content: string;
  similarity: number | null;
  score: number;
}

const CANDIDATES = 40;
const RRF_K = 60;

/**
 * Hybrid retrieval: vector similarity (meaning) + Postgres full-text (exact terms such as
 * clause numbers, product codes, names and figures that embeddings blur), fused with
 * reciprocal-rank fusion.
 *
 * Isolation and freshness are enforced in SQL, not in application code:
 *   - c.user_id = $1 AND d.user_id = $1   -> only the caller's chunks
 *   - d.current_version_id = c.version_id -> only the current version of each document
 */
export async function retrieve(
  userId: string,
  query: string,
  opts: { topK: number; documentIds?: string[] },
): Promise<RetrievedChunk[]> {
  const qvec = pgvector.toSql(await embedQuery(query));
  const docFilter = opts.documentIds?.length ? "AND d.id = ANY($3::uuid[])" : "";
  const params: unknown[] = [userId, qvec];
  if (opts.documentIds?.length) params.push(opts.documentIds);

  const select = `c.id, c.document_id, c.version_id, d.title, v.filename, v.version_no, c.page_start, c.page_end, c.heading, c.kind, c.content`;
  const from = `FROM chunks c
    JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id
    JOIN document_versions v ON v.id = c.version_id
    WHERE c.user_id = $1 AND d.user_id = $1 ${docFilter}`;

  const client = await pool.connect();
  let vectorRows: any[];
  let keywordRows: any[];
  try {
    await client.query("BEGIN");
    // With a global HNSW index, a per-user WHERE filter is applied after the index scan and
    // can return too few rows. Iterative scan keeps searching until it has enough matches.
    await client.query("SET LOCAL hnsw.iterative_scan = 'relaxed_order'");
    vectorRows = (
      await client.query(
        `SELECT ${select}, 1 - (c.embedding <=> $2::vector) AS similarity ${from}
         ORDER BY c.embedding <=> $2::vector LIMIT ${CANDIDATES}`,
        params,
      )
    ).rows;
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  // OR the query terms together (plainto_tsquery ANDs them, which almost never matches a
  // natural-language question), then rank by cover density.
  const kwParams: unknown[] = [userId, query];
  if (opts.documentIds?.length) kwParams.push(opts.documentIds);
  keywordRows = (
    await pool.query(
      `WITH q AS (
         SELECT NULLIF(replace(plainto_tsquery('english', $2)::text, '&', '|'), '')::tsquery AS tsq
       )
       SELECT ${select}, ts_rank_cd(c.tsv, q.tsq) AS rank ${from.replace("WHERE", ", q WHERE")}
         AND q.tsq IS NOT NULL AND c.tsv @@ q.tsq
       ORDER BY rank DESC LIMIT ${CANDIDATES}`,
      kwParams,
    )
  ).rows;

  const fused = new Map<string, RetrievedChunk>();
  const add = (rows: any[], useSim: boolean) =>
    rows.forEach((r, i) => {
      const existing = fused.get(r.id);
      const s = 1 / (RRF_K + i + 1);
      if (existing) {
        existing.score += s;
        if (useSim) existing.similarity = Number(r.similarity);
      } else {
        fused.set(r.id, {
          chunkId: r.id,
          documentId: r.document_id,
          versionId: r.version_id,
          title: r.title,
          filename: r.filename,
          versionNo: r.version_no,
          pageStart: r.page_start,
          pageEnd: r.page_end,
          heading: r.heading,
          kind: r.kind,
          content: r.content,
          similarity: useSim ? Number(r.similarity) : null,
          score: s,
        });
      }
    });
  add(vectorRows, true);
  add(keywordRows, false);
  return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, opts.topK);
}
