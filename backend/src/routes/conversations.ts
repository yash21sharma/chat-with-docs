import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.js";
import { pool } from "../db/pool.js";
import { requireAuth, userIdOf, type AuthedRequest } from "../auth.js";
import { retrieve } from "../rag/retrieve.js";
import { standaloneQuery, streamAnswer, type HistoryTurn } from "../rag/answer.js";
import { checkAnswer, NOT_FOUND_MARKER } from "../rag/citations.js";

export const conversationsRouter = Router();
conversationsRouter.use(requireAuth);

const uuid = z.string().uuid();

conversationsRouter.get("/", async (req, res) => {
  const userId = userIdOf(req);
  const r = await pool.query("SELECT id, title, updated_at FROM conversations WHERE user_id=$1 ORDER BY updated_at DESC LIMIT 100", [userId]);
  res.json({ conversations: r.rows.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updated_at })) });
});

conversationsRouter.post("/", async (req, res) => {
  const userId = userIdOf(req);
  const r = await pool.query("INSERT INTO conversations (user_id) VALUES ($1) RETURNING id, title, updated_at", [userId]);
  res.status(201).json({ conversation: { id: r.rows[0].id, title: r.rows[0].title, updatedAt: r.rows[0].updated_at } });
});

conversationsRouter.delete("/:id", async (req, res) => {
  const userId = userIdOf(req);
  const id = uuid.safeParse(req.params.id);
  if (!id.success) return void res.status(404).json({ error: "Not found" });
  const r = await pool.query("DELETE FROM conversations WHERE id=$1 AND user_id=$2", [id.data, userId]);
  if (r.rowCount === 0) return void res.status(404).json({ error: "Not found" });
  res.json({ ok: true });
});

conversationsRouter.get("/:id/messages", async (req, res) => {
  const userId = userIdOf(req);
  const id = uuid.safeParse(req.params.id);
  if (!id.success) return void res.status(404).json({ error: "Not found" });
  const conv = await pool.query("SELECT id FROM conversations WHERE id=$1 AND user_id=$2", [id.data, userId]);
  if (!conv.rows[0]) return void res.status(404).json({ error: "Not found" });
  const r = await pool.query(
    "SELECT id, role, content, citations, grounding, created_at FROM messages WHERE conversation_id=$1 AND user_id=$2 ORDER BY created_at",
    [id.data, userId],
  );
  res.json({
    messages: r.rows.map((m) => ({ id: m.id, role: m.role, content: m.content, citations: m.citations, grounding: m.grounding, createdAt: m.created_at })),
  });
});

const askBody = z.object({
  content: z.string().trim().min(1).max(4000),
  documentIds: z.array(z.string().uuid()).max(200).optional(),
});

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  keyGenerator: (req) => userIdOf(req),
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Ask a question. Responds with a server-sent event stream:
 *   status  {stage}            searching / answering
 *   delta   {text}             answer text as it is generated (provisional)
 *   final   {message}          the checked, stored answer with citations (authoritative)
 *   error   {error}
 */
conversationsRouter.post("/:id/messages", chatLimiter, async (req, res) => {
  const userId = userIdOf(req);
  const id = uuid.safeParse(req.params.id);
  const body = askBody.safeParse(req.body);
  if (!id.success) return void res.status(404).json({ error: "Not found" });
  if (!body.success) return void res.status(400).json({ error: "Message must be 1-4000 characters" });
  const conv = (await pool.query("SELECT id, title FROM conversations WHERE id=$1 AND user_id=$2", [id.data, userId])).rows[0];
  if (!conv) return void res.status(404).json({ error: "Not found" });

  const question = body.data.content;
  const historyRows = await pool.query(
    "SELECT role, content, grounding FROM messages WHERE conversation_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 8",
    [conv.id, userId],
  );
  const history: HistoryTurn[] = historyRows.rows
    .reverse()
    .filter((m) => m.grounding !== "redacted" && m.grounding !== "error")
    .map((m) => ({ role: m.role, content: m.content }));
  // Keep strict alternation for the API: drop a leading assistant turn or a dangling user turn.
  while (history.length && history[0].role !== "user") history.shift();
  if (history.length && history[history.length - 1].role === "user") history.pop();

  await pool.query("INSERT INTO messages (conversation_id, user_id, role, content) VALUES ($1,$2,'user',$3)", [conv.id, userId, question]);
  if (conv.title === "New chat") {
    await pool.query("UPDATE conversations SET title=$2 WHERE id=$1", [conv.id, question.slice(0, 80)]);
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  const abort = new AbortController();
  res.on("close", () => abort.abort());

  const store = async (content: string, grounding: string, citations: unknown[] = [], sourceDocIds: string[] = []) => {
    const r = await pool.query(
      `INSERT INTO messages (conversation_id, user_id, role, content, citations, grounding, source_document_ids)
       VALUES ($1,$2,'assistant',$3,$4,$5,$6) RETURNING id, created_at`,
      [conv.id, userId, content, JSON.stringify(citations), grounding, sourceDocIds],
    );
    await pool.query("UPDATE conversations SET updated_at=now() WHERE id=$1", [conv.id]);
    return { id: r.rows[0].id, role: "assistant", content, citations, grounding, createdAt: r.rows[0].created_at };
  };

  try {
    send("status", { stage: "searching" });
    const ready = await pool.query(
      `SELECT count(*)::int AS n FROM documents d JOIN document_versions v ON v.id=d.current_version_id
       WHERE d.user_id=$1 AND v.status='ready' ${body.data.documentIds?.length ? "AND d.id = ANY($2::uuid[])" : ""}`,
      body.data.documentIds?.length ? [userId, body.data.documentIds] : [userId],
    );
    if (ready.rows[0].n === 0) {
      const msg = await store(
        body.data.documentIds?.length
          ? "None of the selected documents are ready to search yet."
          : "You don't have any searchable documents yet. Upload a document and wait for it to finish processing, then ask again.",
        "not_found",
      );
      send("final", { message: msg });
      return void res.end();
    }

    const searchQuery = await standaloneQuery(question, history);
    const sources = await retrieve(userId, searchQuery, { topK: config.topK, documentIds: body.data.documentIds });
    if (sources.length === 0) {
      const msg = await store("I couldn't find anything related to this in your documents.", "not_found");
      send("final", { message: msg });
      return void res.end();
    }

    send("status", { stage: "answering", searchQuery: searchQuery !== question ? searchQuery : undefined });
    // Hold back the first few characters so a NOT_FOUND marker never flashes on screen.
    let pending = "";
    let started = false;
    const result = await streamAnswer(
      question,
      history,
      sources,
      (delta) => {
        if (started) return void send("delta", { text: delta });
        pending += delta;
        if (pending.length >= NOT_FOUND_MARKER.length) {
          started = true;
          send("delta", { text: pending.startsWith(NOT_FOUND_MARKER) ? pending.slice(NOT_FOUND_MARKER.length).trimStart() : pending });
        }
      },
      abort.signal,
    );

    if (result.refused) {
      const msg = await store("I can't help with this request.", "error");
      send("final", { message: msg });
      return void res.end();
    }
    const checked = checkAnswer(result.text, sources);
    const docIds = [...new Set(checked.citations.map((c) => c.documentId))];
    const msg = await store(checked.content, checked.grounding, checked.citations, docIds);
    send("final", { message: msg });
    res.end();
  } catch (err) {
    if (abort.signal.aborted) return void res.end();
    console.error("chat failed", err);
    let error = "Something went wrong while answering. Please try again.";
    if (err instanceof Anthropic.AuthenticationError) error = "The server's AI key is missing or invalid. Ask the administrator to set ANTHROPIC_API_KEY.";
    else if (err instanceof Anthropic.RateLimitError) error = "The AI service is busy right now. Please try again in a minute.";
    else if (err instanceof Anthropic.APIConnectionError) error = "Couldn't reach the AI service. Please try again.";
    else if (err instanceof Error && /api key|apiKey|authentication/i.test(err.message)) error = "The server's AI key is missing or invalid. Ask the administrator to set ANTHROPIC_API_KEY.";
    const msg = await store(error, "error").catch(() => null);
    send("error", { error, message: msg });
    res.end();
  }
});
