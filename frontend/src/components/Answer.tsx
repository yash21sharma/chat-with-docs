"use client";

import ReactMarkdown from "react-markdown";
import { useState } from "react";
import type { Citation, DocumentItem, Grounding } from "@/lib/api";

/** Turn [1] markers into links that the renderer below shows as citation chips. */
function linkCitations(text: string): string {
  return text.replace(/\[(\d+)\](?!\()/g, "[$1](#cite-$1)");
}

function pages(c: Citation): string | null {
  if (!c.pageStart) return null;
  return c.pageEnd && c.pageEnd !== c.pageStart ? `pages ${c.pageStart}–${c.pageEnd}` : `page ${c.pageStart}`;
}

export function Answer({
  content,
  citations,
  grounding,
  documents,
  streaming,
}: {
  content: string;
  citations: Citation[];
  grounding: Grounding;
  documents: DocumentItem[];
  streaming?: boolean;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const byN = new Map(citations.map((c) => [c.n, c]));

  if (grounding === "redacted") {
    return <p className="text-sm italic text-stone-500">{content}</p>;
  }

  return (
    <div>
      {grounding === "not_found" && (
        <div className="mb-2 inline-flex items-center gap-2 rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800">
          Not found in your documents
        </div>
      )}
      {grounding === "unverified" && (
        <div className="mb-2 rounded-md bg-red-50 px-2 py-1 text-xs font-medium text-red-800">
          This answer has no source citations. Don&apos;t rely on it without checking your documents.
        </div>
      )}
      {grounding === "error" && <div className="mb-2 rounded-md bg-red-50 px-2 py-1 text-xs font-medium text-red-800">Error</div>}
      <div className="prose-answer">
        <ReactMarkdown
          components={{
            a: ({ href, children }) => {
              const m = /^#cite-(\d+)$/.exec(href ?? "");
              if (!m) return <span className="underline">{children}</span>; // never render arbitrary links from model output
              const n = Number(m[1]);
              const known = byN.has(n);
              return (
                <button
                  type="button"
                  onClick={() => known && setOpen(open === n ? null : n)}
                  className={`mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded px-1 align-text-top text-[11px] font-semibold ${
                    known ? "bg-sky-100 text-sky-800 hover:bg-sky-200" : "bg-stone-100 text-stone-500"
                  }`}
                  title={known ? "Show source" : undefined}
                >
                  {n}
                </button>
              );
            },
            img: () => null,
          }}
        >
          {linkCitations(content)}
        </ReactMarkdown>
        {streaming && <span className="ml-0.5 inline-block h-4 w-2 animate-pulse bg-stone-400 align-middle" />}
      </div>

      {citations.length > 0 && (
        <div className="mt-3 space-y-2">
          <div className="text-xs font-medium uppercase tracking-wide text-stone-500">Sources</div>
          {citations.map((c) => {
            const doc = documents.find((d) => d.id === c.documentId);
            const current = doc?.versions.find((v) => v.id === doc.currentVersionId);
            const stale = doc && current && current.versionNo !== c.versionNo;
            const isPdf = c.filename.toLowerCase().endsWith(".pdf");
            const expanded = open === c.n;
            return (
              <div key={c.n} className={`rounded-lg border text-sm ${expanded ? "border-sky-300 bg-sky-50/50" : "border-stone-200 bg-white"}`}>
                <button type="button" onClick={() => setOpen(expanded ? null : c.n)} className="flex w-full items-start gap-2 px-3 py-2 text-left">
                  <span className="mt-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded bg-sky-100 px-1 text-[11px] font-semibold text-sky-800">{c.n}</span>
                  <span className="flex-1">
                    <span className="font-medium">{c.title}</span>
                    <span className="text-stone-500">
                      {pages(c) && ` · ${pages(c)}`}
                      {c.heading && ` · ${c.heading}`}
                      {` · v${c.versionNo}`}
                    </span>
                    {!doc && <span className="ml-2 text-xs text-red-700">document deleted</span>}
                    {stale && <span className="ml-2 rounded bg-amber-100 px-1.5 text-xs text-amber-800">older version, since replaced</span>}
                  </span>
                  <span className="text-xs text-stone-400">{expanded ? "Hide" : "Show quote"}</span>
                </button>
                {expanded && (
                  <div className="border-t border-stone-200 px-3 py-2">
                    <pre className="max-h-72 overflow-auto whitespace-pre-wrap font-sans text-[13px] leading-relaxed text-stone-700">{c.quote}</pre>
                    {doc && !stale && isPdf && (
                      <a
                        className="mt-2 inline-block text-xs font-medium text-sky-700 underline"
                        href={`/api/documents/${c.documentId}/file${c.pageStart ? `#page=${c.pageStart}` : ""}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open the PDF at this page
                      </a>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
