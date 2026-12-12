import type { Block } from "./types.js";

export interface Chunk {
  ordinal: number;
  kind: "text" | "table";
  heading: string | null;
  pageStart: number | null;
  pageEnd: number | null;
  content: string;
}

/**
 * ~1,200 characters is roughly 300 tokens: small enough that a citation points at a
 * specific passage and the embedding (512-token window) sees all of it, big enough to
 * hold a full answer-bearing paragraph.
 */
export const TARGET_CHARS = 1200;
const MAX_CHARS = 1800;
const OVERLAP_CHARS = 200;

const rowText = (row: string[]) => row.join(" | ");

function splitSentences(text: string): string[] {
  const parts = text.match(/[^.!?]+(?:[.!?]+["')\]]*\s*|$)/g) ?? [text];
  const out: string[] = [];
  for (const p of parts) {
    if (p.length <= MAX_CHARS) out.push(p);
    else for (let i = 0; i < p.length; i += TARGET_CHARS) out.push(p.slice(i, i + TARGET_CHARS));
  }
  return out;
}

function tail(text: string, n: number): string {
  if (text.length <= n) return text;
  const cut = text.slice(-n);
  const sentence = cut.search(/[.!?]\s+[A-Z0-9]/);
  return (sentence >= 0 ? cut.slice(sentence + 1) : cut.slice(cut.indexOf(" ") + 1)).trim();
}

export function chunkBlocks(blocks: Block[]): Chunk[] {
  const chunks: Chunk[] = [];
  let heading: string | null = null;
  let buf: string[] = [];
  let bufLen = 0;
  let pStart: number | null = null;
  let pEnd: number | null = null;

  const push = (kind: Chunk["kind"], content: string, ps: number | null, pe: number | null) => {
    const c = content.trim();
    if (c.length < 20 && kind === "text") return; // page numbers, stray headers
    chunks.push({ ordinal: chunks.length, kind, heading, pageStart: ps, pageEnd: pe, content: c });
  };

  const flush = (keepOverlap: boolean) => {
    if (bufLen === 0) return;
    const text = buf.join("\n\n");
    push("text", text, pStart, pEnd);
    if (keepOverlap) {
      const t = tail(text, OVERLAP_CHARS);
      buf = t ? [t] : [];
      bufLen = t.length;
      pStart = pEnd;
    } else {
      buf = [];
      bufLen = 0;
      pStart = pEnd = null;
    }
  };

  const addText = (text: string, page: number | null) => {
    const pieces = text.length > MAX_CHARS ? splitSentences(text) : [text];
    pieces.forEach((raw, i) => {
      const piece = raw.trim();
      if (!piece) return;
      if (bufLen > 0 && bufLen + piece.length > TARGET_CHARS) flush(true);
      if (pStart === null) pStart = page;
      pEnd = page ?? pEnd;
      // Sentences of one long paragraph are joined with a space; separate paragraphs with a blank line.
      if (i > 0 && buf.length > 0) buf[buf.length - 1] += " " + piece;
      else buf.push(piece);
      bufLen += piece.length;
    });
  };

  for (const block of blocks) {
    if (block.kind === "heading") {
      flush(false);
      heading = block.text.slice(0, 200);
      continue;
    }
    if (block.kind === "text") {
      addText(block.text, block.page);
      continue;
    }
    // Tables: never merged with prose, never split mid-row, and every piece repeats the
    // header row so a chunk like "Pro | $49 | 10" still says what its columns mean.
    flush(false);
    const [header, ...body] = block.rows;
    const headerLine = rowText(header);
    let rows: string[] = [];
    let len = headerLine.length;
    const emit = () => {
      push("table", [headerLine, ...rows].join("\n"), block.page, block.page);
      rows = [];
      len = headerLine.length;
    };
    if (body.length === 0) {
      push("table", headerLine, block.page, block.page);
      continue;
    }
    for (const row of body) {
      const line = rowText(row);
      if (rows.length > 0 && len + line.length > TARGET_CHARS) emit();
      rows.push(line);
      len += line.length + 1;
    }
    if (rows.length) emit();
  }
  flush(false);
  return chunks;
}
