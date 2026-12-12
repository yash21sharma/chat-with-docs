/**
 * Integration tests against a real Postgres + pgvector and the real embedding model.
 * They cover the promises users asked for: privacy between accounts, answers only from the
 * newest version, and delete meaning gone. The LLM call is not exercised here.
 */
import fs from "node:fs";
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { migrate } from "../src/db/migrate.js";
import { pool } from "../src/db/pool.js";
import { idle, resumePending } from "../src/ingest/worker.js";
import { retrieve } from "../src/rag/retrieve.js";

const app = createApp();
const H = { "X-Requested-With": "chatdocs" };
const fixture = (name: string) => path.join(__dirname, "fixtures", name);

async function signup(email: string) {
  const agent = request.agent(app);
  const res = await agent.post("/api/auth/signup").set(H).send({ email, password: "correct horse battery" });
  expect(res.status).toBe(201);
  return { agent, id: res.body.user.id as string };
}

let alice: Awaited<ReturnType<typeof signup>>;
let bob: Awaited<ReturnType<typeof signup>>;
let docId: string;

beforeAll(async () => {
  await migrate();
  await pool.query("TRUNCATE users CASCADE");
  alice = await signup("alice@example.com");
  bob = await signup("bob@example.com");
});

afterAll(async () => {
  await pool.end();
});

describe("auth", () => {
  it("rejects unauthenticated access and duplicate signups", async () => {
    expect((await request(app).get("/api/documents")).status).toBe(401);
    const dup = await request(app).post("/api/auth/signup").set(H).send({ email: "ALICE@example.com", password: "whatever123" });
    expect(dup.status).toBe(409);
  });

  it("rejects wrong passwords without saying whether the email exists", async () => {
    const a = await request(app).post("/api/auth/login").set(H).send({ email: "alice@example.com", password: "wrong-password" });
    const b = await request(app).post("/api/auth/login").set(H).send({ email: "nobody@example.com", password: "wrong-password" });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body.error).toBe(b.body.error);
  });

  it("refuses state-changing requests without the CSRF header", async () => {
    const res = await alice.agent.post("/api/conversations");
    expect(res.status).toBe(403);
  });
});

describe("upload and ingestion", () => {
  it("ingests a PDF in the background and marks it ready", async () => {
    const res = await alice.agent.post("/api/documents").set(H).attach("file", fixture("pricing.pdf"));
    expect(res.status).toBe(201);
    docId = res.body.documentId;
    await idle();
    const list = await alice.agent.get("/api/documents");
    const doc = list.body.documents.find((d: any) => d.id === docId);
    expect(doc.versions[0].status).toBe("ready");
    expect(doc.versions[0].pageCount).toBe(2);
  });

  it("fails a document clearly when its file was lost in a restart mid-processing", async () => {
    // Free hosts wipe local files on restart; on boot the queue resumes and must not hang.
    const res = await bob.agent.post("/api/documents").set(H).attach("file", fixture("two-column.pdf"));
    await idle();
    const v = (await pool.query("SELECT storage_path FROM document_versions WHERE id=$1", [res.body.versionId])).rows[0];
    fs.rmSync(v.storage_path);
    await pool.query("UPDATE document_versions SET status='processing' WHERE id=$1", [res.body.versionId]);
    await resumePending();
    await idle();
    const after = (await pool.query("SELECT status, error FROM document_versions WHERE id=$1", [res.body.versionId])).rows[0];
    expect(after.status).toBe("failed");
    expect(after.error).toMatch(/restarted/);
    await bob.agent.delete(`/api/documents/${res.body.documentId}`).set(H);
  });

  it("rejects unsupported files", async () => {
    const res = await alice.agent.post("/api/documents").set(H).attach("file", Buffer.from("MZ binary"), "virus.exe");
    expect(res.status).toBe(415);
  });

  it("finds the right passage with hybrid search", async () => {
    const hits = await retrieve(alice.id, "How long do I have to ask for my money back?", { topK: 3 });
    expect(hits[0].content).toContain("refund within 30 days");
    const table = await retrieve(alice.id, "Enterprise plan support", { topK: 3 });
    expect(table.some((h) => h.kind === "table" && h.content.includes("Enterprise | Contact sales"))).toBe(true);
  });
});

describe("privacy between accounts", () => {
  it("never shows one user's documents, files or search results to another", async () => {
    expect((await bob.agent.get("/api/documents")).body.documents).toEqual([]);
    expect((await bob.agent.get(`/api/documents/${docId}/file`)).status).toBe(404);
    expect((await bob.agent.delete(`/api/documents/${docId}`).set(H)).status).toBe(404);
    expect(await retrieve(bob.id, "refund within 30 days", { topK: 5 })).toEqual([]);
    // Even naming Alice's document id explicitly in a search filter returns nothing.
    expect(await retrieve(bob.id, "refund", { topK: 5, documentIds: [docId] })).toEqual([]);
    const v = await bob.agent.post("/api/documents").set(H).field("documentId", docId).attach("file", fixture("pricing-v2.pdf"));
    expect(v.status).toBe(404);
  });

  it("keeps conversations private", async () => {
    const conv = await alice.agent.post("/api/conversations").set(H);
    const id = conv.body.conversation.id;
    expect((await bob.agent.get(`/api/conversations/${id}/messages`)).status).toBe(404);
    expect((await bob.agent.post(`/api/conversations/${id}/messages`).set(H).send({ content: "hi" })).status).toBe(404);
  });
});

describe("new versions", () => {
  it("refuses an identical re-upload", async () => {
    const res = await alice.agent.post("/api/documents").set(H).attach("file", fixture("pricing.pdf"));
    expect(res.status).toBe(409);
  });

  it("answers only from the newest version once it is ready, and removes the old one", async () => {
    const before = await pool.query("SELECT id, storage_path FROM document_versions WHERE document_id=$1", [docId]);
    const oldPath = before.rows[0].storage_path;
    const res = await alice.agent.post("/api/documents").set(H).field("documentId", docId).attach("file", fixture("pricing-v2.pdf"));
    expect(res.status).toBe(201);
    expect(res.body.versionNo).toBe(2);
    await idle();

    const hits = await retrieve(alice.id, "refund period days", { topK: 8 });
    const text = hits.map((h) => h.content).join("\n");
    expect(text).toContain("refund within 14 days");
    expect(text).not.toContain("refund within 30 days");
    expect(text).not.toContain("$49");
    expect(hits.every((h) => h.versionNo === 2)).toBe(true);

    const oldChunks = await pool.query("SELECT count(*)::int n FROM chunks WHERE version_id=$1", [before.rows[0].id]);
    expect(oldChunks.rows[0].n).toBe(0);
    expect(fs.existsSync(oldPath)).toBe(false);
    const versions = (await alice.agent.get("/api/documents")).body.documents[0].versions;
    expect(versions.map((v: any) => v.status)).toEqual(["ready", "superseded"]);
  });

  it("treats a re-upload with the same file name as a new version", async () => {
    const res = await alice.agent.post("/api/documents").set(H).attach("file", fs.readFileSync(fixture("pricing.pdf")), "pricing-v2.pdf");
    expect(res.status).toBe(201);
    expect(res.body.isNewVersion).toBe(false); // different name from the original upload: a separate document
    await idle();
    const again = await alice.agent.post("/api/documents").set(H).attach("file", fs.readFileSync(fixture("pricing-v2.pdf")), "pricing-v2.pdf");
    expect(again.status).toBe(201);
    expect(again.body.isNewVersion).toBe(true);
    expect(again.body.documentId).toBe(res.body.documentId);
    await idle();
    await alice.agent.delete(`/api/documents/${res.body.documentId}`).set(H);
  });
});

describe("delete", () => {
  it("removes the document, its chunks, its files, and redacts answers that quoted it", async () => {
    const conv = await alice.agent.post("/api/conversations").set(H);
    const convId = conv.body.conversation.id;
    await pool.query(
      `INSERT INTO messages (conversation_id, user_id, role, content, citations, grounding, source_document_ids)
       VALUES ($1,$2,'assistant','The Pro plan is $59 [1].','[{"n":1,"quote":"Pro | $59 | 10"}]','grounded',$3)`,
      [convId, alice.id, [docId]],
    );
    const paths = (await pool.query("SELECT storage_path FROM document_versions WHERE document_id=$1 AND storage_path IS NOT NULL", [docId])).rows;
    expect(paths.length).toBe(1);

    const res = await alice.agent.delete(`/api/documents/${docId}`).set(H);
    expect(res.status).toBe(200);

    expect((await pool.query("SELECT count(*)::int n FROM chunks WHERE document_id=$1", [docId])).rows[0].n).toBe(0);
    expect((await pool.query("SELECT count(*)::int n FROM document_versions WHERE document_id=$1", [docId])).rows[0].n).toBe(0);
    for (const p of paths) expect(fs.existsSync(p.storage_path)).toBe(false);
    expect(await retrieve(alice.id, "Pro plan price", { topK: 5 })).toEqual([]);

    const msgs = (await alice.agent.get(`/api/conversations/${convId}/messages`)).body.messages;
    expect(msgs[0].grounding).toBe("redacted");
    expect(msgs[0].content).not.toContain("$59");
    expect(msgs[0].citations).toEqual([]);
  });

  it("deleting the account removes everything", async () => {
    await alice.agent.post("/api/documents").set(H).attach("file", fixture("handbook.docx"));
    await idle();
    const res = await alice.agent.delete("/api/auth/me").set(H);
    expect(res.status).toBe(200);
    for (const t of ["documents", "chunks", "conversations", "messages", "document_versions"]) {
      expect((await pool.query(`SELECT count(*)::int n FROM ${t} WHERE user_id=$1`, [alice.id])).rows[0].n).toBe(0);
    }
  });
});
