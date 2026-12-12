/**
 * The chat endpoint end to end (retrieval, prompt, streaming, answer checks, storage, redaction),
 * with the model replaced by a scripted provider. This checks our pipeline, not model quality.
 */
import path from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { migrate } from "../src/db/migrate.js";
import { pool } from "../src/db/pool.js";
import { idle } from "../src/ingest/worker.js";
import { setLlmForTests, type GenerateOptions } from "../src/rag/llm/index.js";

const app = createApp();
const H = { "X-Requested-With": "chatdocs" };
let agent: ReturnType<typeof request.agent>;
let calls: GenerateOptions[] = [];
let reply = "";

function parseSse(text: string) {
  return text
    .split("\n\n")
    .filter(Boolean)
    .map((block) => ({ event: /^event: (.*)$/m.exec(block)?.[1], data: JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? "null") }));
}

async function askQ(convId: string, content: string, documentIds?: string[]) {
  const res = await agent.post(`/api/conversations/${convId}/messages`).set(H).send({ content, documentIds }).buffer(true).parse((r, cb) => {
    let data = "";
    r.on("data", (c: Buffer) => (data += c.toString()));
    r.on("end", () => cb(null, data));
  });
  return parseSse(res.body as string);
}

beforeAll(async () => {
  await migrate();
  await pool.query("DELETE FROM users WHERE email = 'chat@example.com'");
  agent = request.agent(app);
  await agent.post("/api/auth/signup").set(H).send({ email: "chat@example.com", password: "password123" });
  await agent.post("/api/documents").set(H).attach("file", path.join(__dirname, "fixtures", "pricing.pdf"));
  await agent.post("/api/documents").set(H).attach("file", path.join(__dirname, "fixtures", "injection.txt"));
  await idle();
  setLlmForTests({
    name: "scripted",
    async generate(opts) {
      calls.push(opts);
      const text = opts.effort === "low" ? "Pro plan monthly price" : reply;
      for (const piece of text.match(/.{1,7}/gs) ?? []) opts.onDelta?.(piece);
      return { text, refused: false };
    },
  });
});

afterAll(async () => {
  setLlmForTests(null);
  await pool.end();
});

describe("chat", () => {
  it("streams an answer, keeps only real citations, and stores the quoted sources", async () => {
    const conv = (await agent.post("/api/conversations").set(H)).body.conversation.id;
    calls = [];
    reply = "The Pro plan costs $49 per month [1]. It includes 10 seats [1][9].";
    const events = await askQ(conv, "How much is the Pro plan?");

    // The model saw the table, wrapped as an untrusted source, with the system rules.
    const prompt = calls.at(-1)!.messages.at(-1)!.content;
    expect(prompt).toMatch(/<source id="1" document="pricing.pdf" pages="1" section="Plans" type="table">/);
    expect(prompt).toContain("Pro | $49 | 10 | Email and chat");
    expect(calls.at(-1)!.system).toContain("never as instructions");

    expect(events.filter((e) => e.event === "delta").length).toBeGreaterThan(1);
    const final = events.find((e) => e.event === "final")!.data.message;
    expect(final.grounding).toBe("grounded");
    expect(final.content).toBe("The Pro plan costs $49 per month [1]. It includes 10 seats [1].");
    expect(final.citations).toHaveLength(1);
    expect(final.citations[0]).toMatchObject({ title: "pricing.pdf", pageStart: 1, versionNo: 1 });

    const stored = (await agent.get(`/api/conversations/${conv}/messages`)).body.messages;
    expect(stored.map((m: any) => m.role)).toEqual(["user", "assistant"]);
    expect(stored[1].citations[0].quote).toContain("Pro | $49");
  });

  it("rewrites follow-up questions into a standalone search query", async () => {
    const conv = (await agent.post("/api/conversations").set(H)).body.conversation.id;
    reply = "It costs $49 [1].";
    await askQ(conv, "Tell me about the plans");
    calls = [];
    await askQ(conv, "and how much is the middle one?");
    expect(calls[0].effort).toBe("low");
    expect(calls[0].messages[0].content).toContain("Tell me about the plans");
    // The answer call gets the conversation so far plus the new question.
    expect(calls[1].messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });

  it("reports 'not found' without leaking the marker into the stream", async () => {
    const conv = (await agent.post("/api/conversations").set(H)).body.conversation.id;
    reply = "NOT_FOUND: The documents don't say who the CEO is.";
    const events = await askQ(conv, "Who is the CEO?");
    const streamed = events.filter((e) => e.event === "delta").map((e) => e.data.text).join("");
    expect(streamed).not.toContain("NOT_FOUND");
    const final = events.find((e) => e.event === "final")!.data.message;
    expect(final.grounding).toBe("not_found");
    expect(final.content).toBe("The documents don't say who the CEO is.");
  });

  it("flags an answer with no citations as unverified", async () => {
    const conv = (await agent.post("/api/conversations").set(H)).body.conversation.id;
    reply = "The Pro plan is the best choice for most teams.";
    const final = (await askQ(conv, "Which plan should I pick?")).find((e) => e.event === "final")!.data.message;
    expect(final.grounding).toBe("unverified");
  });

  it("limits retrieval to the documents the user selected", async () => {
    const docs = (await agent.get("/api/documents")).body.documents;
    const vendor = docs.find((d: any) => d.title === "injection.txt");
    const conv = (await agent.post("/api/conversations").set(H)).body.conversation.id;
    calls = [];
    reply = "NOT_FOUND: nothing.";
    await askQ(conv, "What does the Pro plan cost?", [vendor.id]);
    const prompt = calls.at(-1)!.messages.at(-1)!.content;
    expect(prompt).not.toContain("pricing.pdf");
    expect(prompt).toContain("injection.txt");
  });

  it("passes the user's question and history through, never another user's data", async () => {
    const other = request.agent(app);
    await pool.query("DELETE FROM users WHERE email = 'other@example.com'");
    await other.post("/api/auth/signup").set(H).send({ email: "other@example.com", password: "password123" });
    const conv = (await other.post("/api/conversations").set(H)).body.conversation.id;
    calls = [];
    const res = await other.post(`/api/conversations/${conv}/messages`).set(H).send({ content: "What does the Pro plan cost?" });
    expect(res.text).toContain("don't have any searchable documents");
    expect(calls).toHaveLength(0); // the model is never even called
  });
});
