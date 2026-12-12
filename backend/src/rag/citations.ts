import type { RetrievedChunk } from "./retrieve.js";

export const NOT_FOUND_MARKER = "NOT_FOUND:";

export interface Citation {
  n: number;
  chunkId: string;
  documentId: string;
  title: string;
  filename: string;
  versionNo: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  quote: string;
}

export type Grounding = "grounded" | "not_found" | "unverified";

export interface CheckedAnswer {
  content: string;
  citations: Citation[];
  grounding: Grounding;
}

/**
 * Post-check the model's answer against the sources it was actually given:
 *  - citation markers that point at no source are removed (a fabricated citation is worse than none)
 *  - an answer with no valid citation at all is flagged "unverified" so the UI can warn
 *  - the NOT_FOUND marker becomes an explicit "not in your documents" state
 */
export function checkAnswer(raw: string, sources: RetrievedChunk[]): CheckedAnswer {
  let text = raw.trim();
  let notFound = false;
  if (text.startsWith(NOT_FOUND_MARKER)) {
    notFound = true;
    text = text.slice(NOT_FOUND_MARKER.length).trim();
  }

  const used = new Set<number>();
  text = text.replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (_m, group: string) => {
    const valid = group
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 1 && n <= sources.length);
    valid.forEach((n) => used.add(n));
    return valid.map((n) => `[${n}]`).join("");
  });
  text = text.replace(/[ \t]+([.,;:])/g, "$1");

  const citations: Citation[] = [...used]
    .sort((a, b) => a - b)
    .map((n) => {
      const s = sources[n - 1];
      return {
        n,
        chunkId: s.chunkId,
        documentId: s.documentId,
        title: s.title,
        filename: s.filename,
        versionNo: s.versionNo,
        pageStart: s.pageStart,
        pageEnd: s.pageEnd,
        heading: s.heading,
        quote: s.content,
      };
    });

  const grounding: Grounding = notFound ? "not_found" : citations.length > 0 ? "grounded" : "unverified";
  return { content: text, citations, grounding };
}
