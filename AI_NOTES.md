# AI setup and notes

## Setup
Built with Claude Code (Claude Opus 5.5) in a cloud sandbox, working from the take-home brief. `CLAUDE.md` holds the standing rules the agent followed; they're the product promises from the brief turned into checkable engineering rules.

## Main prompts
1. The brief itself, plus: "Stack is fixed: TypeScript throughout, Next.js with Tailwind CSS frontend, Express backend. Deliverables: repo with real incremental history; one command to run; README covering how to run it, how it works, decisions and trade-offs, what was deliberately not built and why, and the biggest risks."
2. "Keep this free of cost for now. Use Gemini keys instead of Claude." This led to the provider adapter in `backend/src/rag/llm/`, with Gemini as the default and local embeddings so no second paid service is needed.

The agent was asked to map each user quote in the brief to a concrete mechanism and a test (see the table in the README), and to treat document text as untrusted.

## One place the AI was wrong, and how it was caught

**PDF tables were silently flattened into prose.** The first version of the PDF extractor (`backend/src/ingest/pdf.ts`) rebuilt lines from pdf.js text fragments and split cells wherever the horizontal gap between fragments was large. It type-checked, ran without errors, and the pricing table "came out". But when I printed the actual chunks for the fixture, the table read:

```
Plan Monthly price Seats Support Starter $9 1 Email Pro $49 10 Email and chat ...
```

That's one run-on paragraph. No retriever or model can reliably tell which price belongs to which plan from that, which is exactly the "long PDFs full of tables" complaint in the brief. Dumping the raw fragments showed the cause: pdf.js emits **whitespace-only fragments that span the gap between table cells** (for example `" "` with a width of 80pt), so the code never saw a gap. The fix was to drop whitespace-only fragments before measuring gaps. Now the chunk is:

```
Plan | Monthly price | Seats | Support
Starter | $9 | 1 | Email
Pro | $49 | 10 | Email and chat
```

The same inspection caught a second wrong assumption: the first two-column heuristic assumed that lines in the left and right columns share y-coordinates. In real layouts they usually don't, so the two columns were interleaved line by line. It was replaced by gutter detection on fragment x-positions.

**How it was caught:** not by the tests (none existed for that yet) but by looking at real output for a purpose-built fixture instead of trusting "no errors". Both cases are now regression tests in `backend/test/parsing.test.ts`, and CLAUDE.md tells future agents to inspect extracted chunks before changing extraction.

## Demo video
To be recorded by the author: a short demo, then the decision I'd defend hardest. My pick for that decision is **deleting superseded versions and redacting answers on delete, inside one transaction, instead of soft-hiding them.** It's the only design where "answers never come from the old version" and "delete means gone" are true by construction, not by a filter someone can forget.
