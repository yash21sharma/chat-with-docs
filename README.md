# DocChat: chat with your documents

Sign up, upload your own PDFs, Word files or text files, and ask questions in plain language. Every answer comes only from your documents and cites the passages it used, and you can open each passage. If the answer isn't in your documents, the app says so.

Stack: TypeScript throughout. Next.js 16 + Tailwind CSS 4 frontend, Express 5 backend, Postgres 16 with pgvector, local embeddings (bge-small-en-v1.5 via transformers.js), and Gemini for writing answers. Claude can be swapped in with one setting.

---

## How to run it

You need Docker and a free Gemini API key from https://aistudio.google.com/api-keys.

```bash
cp .env.example .env          # then put your key in GEMINI_API_KEY
docker compose up --build     # first build takes a few minutes (it bakes in the embedding model)
```

Open http://localhost:3000, create an account, and upload a document. When the document shows **Ready**, ask a question.

- No `.env` at all? The app still starts. Sign-up, upload and processing all work, and chat explains that the AI key is missing.
- To use Claude instead of Gemini, set `LLM_PROVIDER=anthropic` and `ANTHROPIC_API_KEY` in `.env`.
- Data is stored in two Docker volumes, `pgdata` and `appdata`. To wipe everything, run `docker compose down -v`.

### Try it online (no Docker)

Live demo: **https://chat-with-docs-fqs3.onrender.com** (free hosting, see the notes below).

- The first visit after 15 idle minutes takes about a minute while the server wakes up.
- Processing is slow on the free server's tenth of a CPU: about 1.5 minutes for a 7-page document, and much longer for a 100-page one. Start with a small file.
- Every question asked on the public link uses the owner's free Gemini quota. When the daily or per-minute limit is hit, chat says so until the quota resets.
- Uploaded files are kept only until the server restarts. Search and chat keep working because the text and embeddings are in the database, but "open original file" stops working for older uploads.

### Deploy to a public URL

The live demo runs on two free services: **Render** runs the app and **Neon** runs Postgres with pgvector. No card is needed for either.

`Dockerfile` and `deploy/start.mjs` (at the repo root) build one container that runs the web server on Render's `$PORT` and the API on localhost inside it, so there is one cold start and the API is never public. `render.yaml` is a Render Blueprint for it. `docker-compose.yml` is still the way to run locally.

1. **Database.** Sign up at https://neon.com, create a project (any region near Render's Oregon or Frankfurt), and copy the connection string from **Connect**. It looks like `postgresql://user:pass@ep-....neon.tech/neondb?sslmode=require`. The app creates the `vector` extension and its tables on first boot.
2. **App.** Sign up at https://render.com with GitHub, choose **New > Blueprint**, pick this repository, and paste the two values Render asks for: `DATABASE_URL` (the Neon string) and `GEMINI_API_KEY`. Render generates `JWT_SECRET` itself. Both values stay Render secrets and never go into git.
3. Wait for the first build (about 5 to 10 minutes), then open the `https://chat-with-docs-....onrender.com` URL Render shows.

Why these hosts: the embedding model needs about 370 MB of RAM, which fits Render's 512 MB free instance (measured with the same limits in Docker). Render's own free Postgres is deleted after 30 days, while Neon's free tier (1 GB, scales to zero) does not expire. Render's paid Starter instance ($7/month) removes the spin-down and has 5 times the CPU.

### Developing without Docker

```bash
docker run -d --name cwd-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=chatdocs -p 5432:5432 pgvector/pgvector:pg16
cd backend && npm install && npm run dev        # API on :4000, downloads the embedding model on first run
cd frontend && npm install && npm run dev       # web on :3000, proxies /api to :4000
```

### Tests

```bash
docker exec cwd-pg psql -U postgres -c "CREATE DATABASE chatdocs_test"
cd backend && npm test
```

31 tests, all against a real Postgres and the real embedding model:

- **Parsing:** PDF tables survive as rows, two-column pages are read in the right order, DOCX tables are kept, and files whose contents aren't a supported type are rejected.
- **Privacy:** user B can't list, open, delete, version, search or chat over user A's documents, even when B knows A's document id.
- **Versions:** after a new version is processed, search returns only the new text. The old version's chunks and file are gone, and an identical re-upload is refused.
- **Delete:** deleting a document removes its versions, chunks, embeddings and files, and redacts chat answers that quoted it. Deleting an account removes everything the account owned.
- **Chat pipeline (with a scripted model):** sources are wrapped and labelled in the prompt, fabricated citation numbers are stripped, a "not found" answer is marked as such, an answer with no citations is flagged, document scoping works, follow-up questions are rewritten, and a user with no documents never reaches the model.

`scripts/make_fixtures.py` regenerates the test documents.

---

## How it works

```
Browser ──> Next.js (UI + same-origin /api proxy) ──> Express API ──> Postgres + pgvector
                                                          │
                                                          ├─ ingestion queue (parse → chunk → embed, in-process)
                                                          ├─ local embedding model (bge-small, ONNX)
                                                          └─ LLM adapter (Gemini default, Claude optional)
```

**Upload.** The API checks the file's magic bytes, not just its extension, and hashes it. It stores the file under `/data/uploads/<user>/<version>` and records a `document_versions` row with status `queued`. A file with the same name as an existing document becomes version N+1 of that document. You can also choose **Upload new version** explicitly.

**Ingestion** runs in the background, one file at a time.

1. **Parse.**
   - **PDF:** pdf.js returns positioned text fragments. Lines are rebuilt from y-coordinates, and wide horizontal gaps split a line into cells, so a table row becomes `Pro | $49 | 10 | Email and chat`. Consecutive multi-cell lines become a table block.
   - **Two-column pages:** a vertical gutter that no text crosses, with prose on both sides, is detected and the columns are read one after the other.
   - **Headings:** detected by font size.
   - **Pages with no text** (scanned images) produce a visible warning instead of failing silently.
   - **DOCX** goes through HTML (mammoth) so tables stay tables. **TXT and Markdown** recognise `#` headings and pipe tables.
2. **Chunk.**
   - **Prose:** about 1,200 characters, with a 200-character overlap.
   - **Tables:** never merged with prose and never split mid-row. Every table chunk repeats the header row, so `Pro | $49 | 10` still says what its columns mean.
   - **Metadata:** each chunk carries its page range and section heading.
3. **Embed** each chunk locally, with the document title and section heading prepended for context.
4. **Commit** in one transaction. Insert the chunks, mark the version `ready`, switch `documents.current_version_id` to it, then delete the older versions' chunks and files. At every moment exactly one version of a document is searchable.

**Ask.**

1. **Follow-ups:** a follow-up question is first rewritten into a standalone search query using the conversation.
2. **Hybrid retrieval:** pgvector cosine search (meaning) plus Postgres full-text search (exact terms like clause numbers, names and amounts), fused with reciprocal-rank fusion. The SQL itself restricts results to the user's own chunks of the current version of each document. The top 8 chunks go to the model.
3. **The prompt** wraps each chunk in `<source id=… document=… pages=…>` tags. It tells the model to answer only from those sources, to cite every statement as `[n]`, to start with `NOT_FOUND:` when the answer isn't there, to say so when sources conflict, and to treat source text as data, never as instructions.
4. **Streaming:** the answer streams to the browser over server-sent events.
5. **Post-check:** citation numbers that don't match a provided source are removed. An answer with no valid citation is stored as `unverified` and shown with a red warning. `NOT_FOUND` becomes an amber "Not found in your documents" badge.
6. **Sources:** each cited source is shown under the answer with its document, page, section, version and the exact quoted text. For PDFs there is also a link that opens the file at that page.

---

## Decisions and trade-offs

The brief listed six things early users said. Each one maps to a specific decision.

| What users said | What the app does |
|---|---|
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | Answers come only from retrieved sources and are cited per statement. Fabricated citations are stripped, and answers without citations are visibly flagged. There is an explicit "not found" state. Every citation shows the exact quoted text, page and version, and can open the PDF at that page. |
| "My documents are private." | Every query is scoped by `user_id` inside the SQL, not filtered afterwards. Files are stored per user, with names that never come from user input. Embeddings are computed locally, so document text is never sent to an embedding vendor. Session cookies are httpOnly, there is CSRF protection, and the database isn't exposed outside Docker. Integration tests try to cross accounts. |
| "I can't have answers coming from the old version." | Versions are explicit. Switching versions is a single transaction, and the old version's chunks and file are deleted, not just hidden. The old version stays searchable until the new one is ready, so there is no gap. Past answers that cite an old version are labelled "older version, since replaced". |
| "Long PDFs full of tables." | Layout-aware PDF extraction keeps rows and cells. Chunks are table-aware and repeat the header row. Hybrid search finds exact figures and codes. A visible warning appears for pages that have no extractable text. |
| "Documents written by other people." | Source text is treated as untrusted. It is fenced in tags, the model is told never to follow instructions inside it, markup is escaped, and model output is rendered as Markdown with links and images disabled. The test fixture `injection.txt` contains an injection attempt. |
| "When I delete something, I expect it to be gone." | Delete is a hard delete of the document, every version, every chunk and embedding, and the stored files. It also redacts the text and quotes of any chat answer that cited the document. Deleting the account removes everything. |

Other choices:

- **Postgres + pgvector, not a separate vector database.** Documents, versions, chunks, chats and vectors live in one transactional store. That makes the atomic version switch, the cascading deletes and the per-user SQL filter simple and reliable. HNSW uses `iterative_scan` so per-user filtering still returns enough results as the table grows.
- **Local embeddings.** They are free, they keep document text in-house, and they need no second API key. The model is baked into the Docker image, so nothing is downloaded at runtime. The cost: bge-small is weaker than the best hosted embedding models and works best in English. Hybrid keyword search covers part of the gap.
- **Gemini by default, behind a small adapter.** It has a free tier, which mattered for this project. `rag/llm/` has a Gemini adapter and a Claude adapter, about 50 lines each. The free tier's low per-minute rate limit is the main operational cost, and the UI explains it when it's hit.
- **In-process ingestion queue.** The queue state lives in Postgres, so a restart re-queues unfinished work. It's simple and has no extra service. It doesn't scale past one API instance (see below).
- **A same-origin proxy (a Next.js route handler) instead of CORS.** The cookie stays first-party, and request and response bodies are streamed, so uploads and server-sent events pass through untouched.
- **Email and password with bcrypt and a JWT cookie.** It's the smallest auth that is actually secure, with no external identity provider to configure for reviewers.

## What I chose not to build, and why

- **OCR for scanned PDFs.** It needs a heavy dependency (Tesseract or a vision model) and is slow and error-prone on exactly the kind of tables users care about. Instead, the app tells the user which pages couldn't be read, so missing content is never silent. This is the first thing I'd add.
- **Spreadsheets (XLSX/CSV), PowerPoint, images and HTML.** They're valuable, but each needs its own extraction. I focused on doing PDF and DOCX well.
- **Email verification, password reset and OAuth.** They need an email provider or an identity provider configured to try the app. They're required before a public launch.
- **Sharing, teams and workspaces.** Privacy per user was the requirement. Sharing adds an access-control model that is easy to get wrong.
- **Reranking with a cross-encoder or an LLM.** It would improve precision, but adds latency and cost on a free tier. Hybrid search with RRF is a solid baseline.
- **Answer quality evaluation (an eval set).** The automated tests check the pipeline (isolation, freshness, citations), not the model's answer quality. A real eval set of questions over representative documents is the next step before tuning prompts or chunk sizes.
- **Version history you can query.** Old versions are deleted, as users asked. Asking "what changed between v1 and v2" would need old versions to be kept, which conflicts with "answers never come from the old one" unless the user explicitly asks.
- **Per-user storage quotas and billing.** There is a 25 MB per-file limit and rate limits on auth and chat, but no total quota.

## Biggest risks

1. **Confident wrong answers.** Retrieval can miss the right passage, or the model can misread a table and still cite a real source. Citations make errors checkable, but they don't prevent them, and users who "make real decisions" may not click through. Mitigations to add next: an eval set, reranking, a minimum relevance threshold, and showing "low confidence" when the top sources score weakly.
2. **Extraction quality on real-world PDFs.** Merged cells, tables that span pages, rotated text, multi-column layouts my heuristic doesn't recognise, and scans. When extraction is wrong, everything downstream is wrong while still looking well sourced. This is the biggest quality lever and needs a corpus of real customer files.
3. **Privacy relies on application code.** Isolation is enforced in every SQL query and covered by tests, but one forgotten `user_id` filter in a future feature would leak data. Before launch I'd add Postgres row-level security as a second layer. Separately, document text is sent to the LLM vendor at question time, and that has to be in the privacy policy. On Gemini's free tier, Google may use the data to improve its products, so a paid tier or another provider is needed for real customer documents.
4. **Prompt injection from third-party documents.** The fencing and instructions reduce it, but no prompt fully prevents a malicious document from steering an answer. The impact is limited because the model has no tools and can only write text that the UI renders without links, but a subtly falsified answer is still possible.
5. **Scale and operations.** The in-process ingestion queue, embedding on the API's CPU, and files on a local volume are all single-node. A large upload slows chat for everyone on that instance. The path forward is a separate worker with a real queue, object storage (S3) with encryption, and backups that respect deletion (backups currently can't "forget" a deleted document until they expire).
6. **Free-tier limits.** Gemini's free-tier rate limits will throttle real use with several users, and the public demo spends the owner's quota. The free Render instance sleeps when idle, has a tenth of a CPU, and loses uploaded files on restart. That's fine for evaluation, not for production.

---

## Repository layout

```
backend/
  src/
    app.ts, index.ts         Express app, startup (migrate, warm model, resume queue)
    auth.ts, routes/auth.ts  sessions, sign-up/in/out, delete account
    routes/documents.ts      upload, list, open file, delete (with redaction)
    routes/conversations.ts  chats and the streaming ask endpoint
    ingest/                  pdf.ts, docx.ts, text.ts, chunk.ts, worker.ts
    rag/                     embed.ts, retrieve.ts, answer.ts, citations.ts, llm/ (gemini, anthropic)
    db/schema.sql            the whole schema
  test/                      parsing, citations, api (privacy/versions/delete), chat pipeline
frontend/
  src/app/api/[...path]/route.ts   same-origin streaming proxy to the API
  src/components/                  Workspace, Documents, Answer, AuthForm
docker-compose.yml
CLAUDE.md                          the AI setup used to build this
AI_NOTES.md                        prompts used and where the AI was wrong
```
