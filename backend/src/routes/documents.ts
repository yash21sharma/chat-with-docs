import crypto from "node:crypto";
import fs from "node:fs";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { config } from "../config.js";
import { pool, withTx } from "../db/pool.js";
import { requireAuth, userIdOf, type AuthedRequest } from "../auth.js";
import { removeFile, saveVersionFile } from "../storage.js";
import { detectType, SUPPORTED_EXTENSIONS } from "../ingest/parse.js";
import { enqueue } from "../ingest/worker.js";
import { REDACTED_TEXT } from "../redact.js";

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1 } });
const uuid = z.string().uuid();

function cleanTitle(filename: string): string {
  // Browsers send latin1-decoded UTF-8 names through multer; recover them.
  const name = Buffer.from(filename, "latin1").toString("utf8");
  return name.replace(/[\u0000-\u001f]/g, "").slice(0, 200) || "Untitled";
}

documentsRouter.get("/", async (req, res) => {
  const userId = userIdOf(req);
  const docs = await pool.query(
    `SELECT d.id, d.title, d.current_version_id, d.created_at, d.updated_at,
       COALESCE(json_agg(json_build_object(
         'id', v.id, 'versionNo', v.version_no, 'filename', v.filename, 'status', v.status, 'error', v.error,
         'pageCount', v.page_count, 'chunkCount', v.chunk_count, 'warnings', v.warnings, 'sizeBytes', v.size_bytes,
         'createdAt', v.created_at, 'readyAt', v.ready_at
       ) ORDER BY v.version_no DESC) FILTER (WHERE v.id IS NOT NULL), '[]') AS versions
     FROM documents d LEFT JOIN document_versions v ON v.document_id = d.id
     WHERE d.user_id = $1
     GROUP BY d.id ORDER BY d.updated_at DESC`,
    [userId],
  );
  res.json({
    documents: docs.rows.map((d) => ({
      id: d.id,
      title: d.title,
      currentVersionId: d.current_version_id,
      createdAt: d.created_at,
      updatedAt: d.updated_at,
      versions: d.versions,
    })),
  });
});

/**
 * Upload a document, or a new version of one.
 * - documentId given: new version of that document.
 * - otherwise, if the user already has a document with the same file name, it becomes a new
 *   version of it (users told us they re-upload newer copies; we don't want two "Handbook.pdf"s
 *   both answering). The response says so, and the UI tells the user.
 */
documentsRouter.post("/", upload.single("file"), async (req, res) => {
  const userId = userIdOf(req);
  const file = req.file;
  if (!file) {
    res.status(400).json({ error: "No file uploaded" });
    return;
  }
  const filename = cleanTitle(file.originalname);
  const kind = detectType(filename, file.buffer);
  if (!kind) {
    res.status(415).json({ error: `Unsupported file. Upload one of: ${SUPPORTED_EXTENSIONS.join(", ")}` });
    return;
  }
  const explicitDoc = req.body?.documentId ? uuid.safeParse(req.body.documentId) : null;
  if (explicitDoc && !explicitDoc.success) {
    res.status(400).json({ error: "Invalid document id" });
    return;
  }
  const sha256 = crypto.createHash("sha256").update(file.buffer).digest("hex");

  const result = await withTx(async (client) => {
    let doc;
    if (explicitDoc?.success) {
      doc = (await client.query("SELECT id, title FROM documents WHERE id=$1 AND user_id=$2 FOR UPDATE", [explicitDoc.data, userId])).rows[0];
      if (!doc) return { status: 404 as const, body: { error: "Document not found" } };
    } else {
      doc = (await client.query("SELECT id, title FROM documents WHERE user_id=$1 AND title=$2 ORDER BY created_at LIMIT 1 FOR UPDATE", [userId, filename])).rows[0];
    }
    let isNewVersion = !!doc;
    if (!doc) {
      doc = (await client.query("INSERT INTO documents (user_id, title) VALUES ($1,$2) RETURNING id, title", [userId, filename])).rows[0];
      isNewVersion = false;
    } else {
      const latest = (await client.query("SELECT sha256, status FROM document_versions WHERE document_id=$1 ORDER BY version_no DESC LIMIT 1", [doc.id])).rows[0];
      if (latest && latest.sha256 === sha256 && latest.status !== "failed") {
        return { status: 409 as const, body: { error: `This file is identical to the latest version of "${doc.title}".` } };
      }
    }
    const next = (await client.query("SELECT COALESCE(MAX(version_no),0)+1 AS n FROM document_versions WHERE document_id=$1", [doc.id])).rows[0].n;
    const version = (
      await client.query(
        `INSERT INTO document_versions (document_id, user_id, version_no, filename, mime_type, size_bytes, sha256)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [doc.id, userId, next, filename, file.mimetype, file.size, sha256],
      )
    ).rows[0];
    const storagePath = await saveVersionFile(userId, version.id, file.buffer);
    await client.query("UPDATE document_versions SET storage_path=$2 WHERE id=$1", [version.id, storagePath]);
    await client.query("UPDATE documents SET updated_at=now() WHERE id=$1", [doc.id]);
    return { status: 201 as const, body: { documentId: doc.id, versionId: version.id, versionNo: next, isNewVersion, title: doc.title }, versionId: version.id };
  });

  if (result.status === 201) enqueue(result.versionId!);
  res.status(result.status).json(result.body);
});

/** Serve the current version's original file, so a citation can open the source page. */
documentsRouter.get("/:id/file", async (req, res) => {
  const userId = userIdOf(req);
  const id = uuid.safeParse(req.params.id);
  if (!id.success) {
    res.status(404).end();
    return;
  }
  const row = (
    await pool.query(
      `SELECT v.storage_path, v.filename, v.mime_type FROM documents d JOIN document_versions v ON v.id = d.current_version_id
       WHERE d.id=$1 AND d.user_id=$2`,
      [id.data, userId],
    )
  ).rows[0];
  if (!row?.storage_path || !fs.existsSync(row.storage_path)) {
    res.status(404).json({ error: "File not found" });
    return;
  }
  const isPdf = row.filename.toLowerCase().endsWith(".pdf");
  res.setHeader("Content-Type", isPdf ? "application/pdf" : row.filename.endsWith(".docx") ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "text/plain; charset=utf-8");
  res.setHeader("Content-Disposition", `${isPdf ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(row.filename)}`);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  fs.createReadStream(row.storage_path).pipe(res);
});

/**
 * Delete means gone: the document, every version, every chunk and embedding, the stored files,
 * and the text of any chat answer that quoted it.
 */
documentsRouter.delete("/:id", async (req, res) => {
  const userId = userIdOf(req);
  const id = uuid.safeParse(req.params.id);
  if (!id.success) {
    res.status(404).json({ error: "Document not found" });
    return;
  }
  const paths = await withTx(async (client) => {
    const doc = (await client.query("SELECT id FROM documents WHERE id=$1 AND user_id=$2 FOR UPDATE", [id.data, userId])).rows[0];
    if (!doc) return null;
    const files = (await client.query("SELECT storage_path FROM document_versions WHERE document_id=$1", [doc.id])).rows
      .map((r) => r.storage_path as string | null)
      .filter(Boolean);
    await client.query(
      `UPDATE messages SET content=$3, citations='[]'::jsonb, grounding='redacted', source_document_ids='{}'
       WHERE user_id=$1 AND $2 = ANY(source_document_ids)`,
      [userId, doc.id, REDACTED_TEXT],
    );
    await client.query("DELETE FROM documents WHERE id=$1", [doc.id]); // cascades to versions + chunks
    return files;
  });
  if (paths === null) {
    res.status(404).json({ error: "Document not found" });
    return;
  }
  for (const p of paths) await removeFile(p);
  res.json({ ok: true });
});
