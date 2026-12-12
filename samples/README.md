# Sample documents

Fictional documents built to be hard for a RAG app: tables, footnotes, two-column pages, a scanned page, hidden prompt injections, and a contract with a second version. Upload one, then ask the questions from its matching `*-test-questions.md` file, which lists the expected answers and the parser quirks each file exposes.

| File | Questions |
|---|---|
| `quillmere-pricing-guide.pdf` (9 pages) | `quillmere-test-questions.md` |
| `velmora-ferry-handbook.pdf` | `velmora-test-questions.md` |
| `quillmere-nordvik-reseller-agreement.docx`, then `v2/` of the same name as a new version | `reseller-agreement-test-questions.md` |

`generators/` holds the scripts that made them (`make_pdf.py`, `make_docx.py <out> <1|2>`) and `dump-chunks.mts`, which prints the chunks exactly as the app stores them.
