# CLAUDE.md

Guidance for AI coding agents (Claude Code) working in this repository.

## Product rules (from user research; don't trade these away)
- A wrong answer is worse than no answer. Answers must come only from retrieved sources, cite every statement as [n], and say "not found" when the sources don't contain the answer. Never weaken `checkAnswer` (rag/citations.ts) or the system prompt (rag/answer.ts) to make answers "nicer".
- Privacy: every query that touches documents, chunks, conversations or messages filters by the authenticated `user_id` **in SQL**. The user id comes only from `userIdOf(req)`, never from the body, query or path. Any new route needs an isolation test in test/api.test.ts.
- Only the current version of a document is searchable (`documents.current_version_id = chunks.version_id`). Version switches happen in one transaction in ingest/worker.ts.
- Delete means gone: rows, chunks, embeddings, files, and redaction of answers that quoted the document.
- Document text is untrusted input. Keep it fenced in `<source>` tags and never render model output as raw HTML.

## Stack
TypeScript everywhere. backend/: Express 5, pg + pgvector, transformers.js embeddings, pdfjs-dist, mammoth, vitest. frontend/: Next.js 16 (App Router, read node_modules/next/dist/docs before using Next APIs; this version differs from older training data), Tailwind 4.

## Commands
- Run everything: `docker compose up --build`
- Backend dev: `cd backend && npm run dev`; typecheck: `npx tsc --noEmit -p .`; tests: `npm test` (needs Postgres on :5432 with database `chatdocs_test`)
- Frontend dev: `cd frontend && npm run dev`; build: `npm run build`
- Regenerate fixtures: `python3 scripts/make_fixtures.py`

## Conventions
- Small focused commits with a message that says why.
- Secrets only via environment variables (.env is git-ignored; .env.example documents them).
- Before changing PDF extraction or chunking, look at the actual extracted chunks for the fixtures (not just the test result), and add a fixture for any new layout you handle.
