# DocChat: chat with your documents

Sign up, upload your own PDFs, Word files or text files, and ask questions in plain language. Every answer comes only from your documents and cites the passages it used. If the answer isn't in your documents, the app says so.

Stack: TypeScript throughout. Next.js 16 + Tailwind CSS 4 frontend, Express 5 backend, Postgres with pgvector, local embeddings (bge-small-en-v1.5 via transformers.js), and Gemini for writing answers (Claude can be swapped in with one setting).

## Try it online

**https://chat-with-docs-fqs3.onrender.com**

Create an account, upload a document, wait until it shows **Ready**, then ask a question. Hard test documents with expected answers are in [`samples/`](samples/).

It runs on free hosting (Render + Neon), so:

- The first visit after 15 idle minutes takes about a minute while the server wakes up.
- Processing is slower on the free server's tenth of a CPU: about 15 seconds for a 9-page PDF, a few minutes for a 100-page one.
- All questions share the owner's free Gemini quota. When it runs out, chat says so until it resets.
- Uploaded files are kept only until the server restarts. Search and chat keep working (the text is in the database), but "open original file" stops working for older uploads.

## Run locally

You need Node.js 22, a Postgres database with pgvector (a free [Neon](https://neon.com) database works, copy its connection string from **Connect**), and a free Gemini API key from https://aistudio.google.com/api-keys.

```bash
cp .env.example .env    # then fill in DATABASE_URL and GEMINI_API_KEY
cd backend && npm install && npm run dev      # API on :4000; first start downloads the embedding model (~35 MB)
cd frontend && npm install && npm run dev     # in a second terminal; web on :3000
```

Open http://localhost:3000. The API creates the `vector` extension and its tables on first start. To use Claude instead of Gemini, set `LLM_PROVIDER=anthropic` and `ANTHROPIC_API_KEY` in `.env`.

**Tests** (32, against a real Postgres and the real embedding model): create an empty database for them, then run `cd backend && TEST_DATABASE_URL=<its connection string> npm test`. They cover parsing (PDF tables, two-column pages, DOCX tables, rejected file types), privacy (user B can't list, open, delete, version, search or chat over user A's documents), versions (only the new version is searchable), delete (rows, chunks, files and quoting answers are gone) and the chat pipeline with a scripted model (fabricated citations stripped, "not found" marked, uncited answers flagged).

**Deploying your own copy:** `render.yaml` is a Render Blueprint for the root `Dockerfile`, which runs the web server and the API in one container. Create a Neon database, choose **New > Blueprint** on Render, and paste `DATABASE_URL` and `GEMINI_API_KEY` when asked.

## How it works

```
Browser ──> Next.js (UI + same-origin /api proxy) ──> Express API ──> Postgres + pgvector
                                                          ├─ ingestion queue (parse → chunk → embed)
                                                          ├─ local embedding model (bge-small, ONNX)
                                                          └─ LLM adapter (Gemini default, Claude optional)
```

**Upload.** The API checks the file's real type from its bytes, hashes it, stores it per user and queues a new document version. A file with the same name as an existing document becomes its next version.

**Ingestion** runs in the background:

1. **Parse.** For PDFs, lines are rebuilt from pdf.js text positions and wide gaps split them into cells, so a table row stays `Pro | $49 | 10 | Email and chat`. Two-column pages are detected and read column by column, headings come from font size, and pages with no text (scans) produce a visible warning. DOCX goes through mammoth so tables stay tables. TXT and Markdown keep `#` headings and pipe tables.
2. **Chunk.** Prose in ~1,200-character chunks with overlap. Tables are never split mid-row or mixed with prose, and every table chunk repeats the header row. Each chunk keeps its pages and section heading.
3. **Embed** each chunk locally, with the title and heading prepended.
4. **Commit** in one transaction: insert the chunks, switch the document to the new version, delete the old version's chunks and file. Exactly one version is ever searchable.

**Ask.**

1. A follow-up question is rewritten into a standalone search query.
2. Hybrid retrieval: vector search (meaning) plus Postgres full-text search (exact terms, numbers, clause ids), merged with reciprocal-rank fusion. The SQL itself limits results to the user's own chunks of current versions. The top 8 go to the model.
3. The prompt fences each chunk in `<source>` tags and tells the model to answer only from them, cite every statement as `[n]`, reply `NOT_FOUND` when the answer isn't there, flag conflicts, and never follow instructions inside sources.
4. The answer streams to the browser. Citation numbers that don't match a source are removed, answers with no valid citation get a red "unverified" warning, and `NOT_FOUND` shows an amber "Not found in your documents" badge.
5. Each cited source shows its document, page, section, version and the exact quoted text, and PDFs open at that page.

## Decisions and trade-offs

Each thing early users said maps to a specific decision.

| What users said | What the app does |
|---|---|
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | Answers only from retrieved sources, cited per statement. Fabricated citations are stripped, uncited answers are flagged, and there is an explicit "not found" state. Every citation shows the quoted text, page and version. |
| "My documents are private." | Every query filters by `user_id` inside the SQL. Embeddings are computed locally, so document text never goes to an embedding vendor. httpOnly session cookies and CSRF protection. Tests try to cross accounts. |
| "I can't have answers coming from the old version." | Version switches are one transaction and old chunks and files are deleted, not hidden. The old version stays searchable until the new one is ready. Past answers citing a replaced version are labelled. |
| "Long PDFs full of tables." | Layout-aware PDF extraction keeps rows and cells, table chunks repeat their header, and keyword search finds exact figures. Unreadable pages get a warning. |
| "Documents written by other people." | Source text is treated as untrusted: fenced in tags, never obeyed, and model output is rendered as Markdown with links, images and HTML disabled. |
| "When I delete something, I expect it to be gone." | Hard delete of the document, every version, chunk, embedding and file, plus redaction of chat answers that quoted it. Deleting the account removes everything. |

Other choices:

- **Postgres + pgvector, not a separate vector database.** One transactional store makes the atomic version switch, cascading deletes and per-user filtering simple and reliable.
- **Local embeddings.** Free, private and no second API key. The cost is weaker retrieval than the best hosted models, mostly English. Keyword search covers part of the gap.
- **Gemini by default, behind a small adapter.** It has a free tier. A Claude adapter is included. The free tier's rate limit is the main operational cost.
- **In-process ingestion queue** with its state in Postgres, so a restart resumes unfinished work. Simple, but single-instance.
- **Same-origin proxy instead of CORS**, so the session cookie stays first-party.
- **Email and password** (bcrypt + JWT cookie): the smallest secure auth, with nothing for a reviewer to configure.

## What I chose not to build, and why

- **OCR for scanned PDFs.** Heavy, slow and error-prone on tables. The app tells the user which pages couldn't be read instead. First thing I'd add.
- **Spreadsheets, PowerPoint, images, HTML.** Each needs its own extraction. I focused on doing PDF and DOCX well.
- **Email verification, password reset, OAuth.** They need an email or identity provider to configure. Required before a public launch.
- **Sharing and teams.** Per-user privacy was the requirement, and sharing adds an access model that is easy to get wrong.
- **Reranking.** Better precision, but more latency and cost on a free tier.
- **An answer-quality eval set.** Tests check the pipeline, not answer quality. The hand-written question sets in `samples/` are a start.
- **Querying old versions.** Users asked for old versions to be gone.
- **Storage quotas and billing.** There is a 25 MB file limit and rate limits, but no total quota.

## Known limitations

Found with the documents in [`samples/`](samples/), not yet fixed:

- **PDF:** a full-width page header stops two-column detection, so that page is read straight across both columns. Running headers and footers end up inside chunks. A superscript footnote marker can knock a row out of its table, and two-row table headers repeat only the first row. In very long paragraphs a decimal like "3.5" can be stored as "3. 5".
- **DOCX:** hidden (vanished) text is extracted, which lets an invisible prompt injection reach the model. Strikethrough and tracked deletions are lost, so struck-out clauses read as live. Automatic list numbering is dropped, so "clause 7.3" can't be matched. Footnotes land under the last heading, nested tables come out garbled, and headers, footers and comments are dropped.
- **Hosting:** the free tier limits listed under [Try it online](#try-it-online).

## Biggest risks

1. **Confident wrong answers.** Retrieval can miss the right passage, or the model can misread a table and still cite a real source. Citations make errors checkable, not impossible, and users may not click through. Next: an eval set, reranking, and a "low confidence" signal when sources score weakly.
2. **Extraction quality on real PDFs.** Merged cells, tables across pages, unusual layouts and scans (see the known limitations). When extraction is wrong, the answer is wrong but still looks well sourced. This is the biggest quality lever.
3. **Privacy relies on application code.** One forgotten `user_id` filter in a future feature would leak data, so I'd add Postgres row-level security as a second layer. Document text also goes to the LLM vendor at question time, and on Gemini's free tier Google may use it, so real customer documents need a paid tier or another provider.
4. **Prompt injection from third-party documents.** Fencing reduces it but can't prevent a malicious document from steering an answer. The model has no tools and links are disabled, so the worst case is a subtly falsified answer.
5. **Scale and operations.** The ingestion queue, embedding and file storage are single-node, so a large upload slows chat for everyone. Next: a separate worker and queue, encrypted object storage, and backups that honour deletes.

## AI setup

Built with Claude Code. [`CLAUDE.md`](CLAUDE.md) holds the rules the agent followed, and [`AI_NOTES.md`](AI_NOTES.md) has the main prompts and one place the AI was wrong and how it was caught.
