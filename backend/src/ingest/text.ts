import type { Block, ParsedDocument } from "./types.js";

/** Plain text and Markdown. Recognises '#' headings and pipe tables. */
export function parseText(data: Buffer): ParsedDocument {
  const raw = data.toString("utf8").replace(/\r\n?/g, "\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  let table: string[][] = [];
  const flushPara = () => {
    const t = para.join(" ").replace(/\s+/g, " ").trim();
    if (t) blocks.push({ kind: "text", text: t, page: null });
    para = [];
  };
  const flushTable = () => {
    if (table.length) blocks.push({ kind: "table", rows: table, page: null });
    table = [];
  };
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (/^\|.*\|$/.test(trimmed)) {
      flushPara();
      if (/^\|[\s:|-]+\|$/.test(trimmed)) continue; // markdown separator row
      table.push(trimmed.slice(1, -1).split("|").map((c) => c.trim()));
      continue;
    }
    flushTable();
    const heading = /^#{1,6}\s+(.*)$/.exec(trimmed);
    if (heading) {
      flushPara();
      blocks.push({ kind: "heading", text: heading[1], page: null });
    } else if (trimmed === "") {
      flushPara();
    } else {
      para.push(trimmed);
    }
  }
  flushTable();
  flushPara();
  return { blocks, pageCount: null, warnings: [] };
}
