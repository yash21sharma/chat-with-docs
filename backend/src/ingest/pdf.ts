import type { Block, ParsedDocument } from "./types.js";

/**
 * PDF text extraction that keeps table rows intact.
 *
 * pdf.js gives us positioned text fragments, not lines or tables. Naive extraction
 * (join every fragment with a space) turns a table into a soup of numbers that no
 * retriever or model can read. Instead we rebuild lines from y-coordinates and use
 * horizontal gaps to split a line into cells, so a table row becomes "Plan | Price | Seats".
 */

export interface Fragment {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number; // font height
}

interface Line {
  y: number;
  h: number;
  cells: { text: string; x: number; end: number }[];
}

const median = (xs: number[]) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

export function fragmentsToLines(frags: Fragment[]): Line[] {
  // pdf.js emits whitespace-only items that span the gap between table cells; drop them so the gap is visible.
  const items = frags.filter((f) => f.str.trim().length > 0).sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Fragment[][] = [];
  for (const f of items) {
    const row = rows[rows.length - 1];
    const tol = Math.max(2, (row?.[0]?.h ?? f.h) * 0.5);
    if (row && Math.abs(row[0].y - f.y) <= tol) row.push(f);
    else rows.push([f]);
  }
  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    const h = median(row.map((f) => f.h)) || 10;
    const cellGap = Math.max(h * 1.2, 8);
    const cells: Line["cells"] = [];
    let cur: Line["cells"][number] | null = null;
    for (const f of row) {
      if (!cur) {
        cur = { text: f.str, x: f.x, end: f.x + f.w };
        continue;
      }
      const gap = f.x - cur.end;
      if (gap > cellGap) {
        cells.push(cur);
        cur = { text: f.str, x: f.x, end: f.x + f.w };
      } else {
        const needsSpace = gap > h * 0.12 && !cur.text.endsWith(" ") && !f.str.startsWith(" ");
        cur.text += (needsSpace ? " " : "") + f.str;
        cur.end = Math.max(cur.end, f.x + f.w);
      }
    }
    if (cur) cells.push(cur);
    for (const c of cells) c.text = c.text.replace(/\s+/g, " ").trim();
    return { y: row[0].y, h, cells: cells.filter((c) => c.text.length > 0) };
  }).filter((l) => l.cells.length > 0);
}

/**
 * Two-column layouts: if a vertical gutter near the middle of the page is crossed by
 * (almost) no text, and both sides hold prose-length lines, read the left column
 * top-to-bottom and then the right one. Without this, lines from both columns at the same
 * height are merged and the text is garbled. Requiring prose-length lines on both sides
 * keeps a wide table (whose column gaps are also "gutters") from being split.
 */
export function splitColumns(frags: Fragment[], pageWidth: number): Fragment[][] {
  const items = frags.filter((f) => f.str.trim().length > 0);
  if (items.length < 20) return [frags];
  let best: { x: number; crossing: number } | null = null;
  for (let x = pageWidth * 0.3; x <= pageWidth * 0.7; x += 2) {
    const crossing = items.filter((f) => f.x < x - 1 && f.x + f.w > x + 1).length;
    if (!best || crossing < best.crossing || (crossing === best.crossing && Math.abs(x - pageWidth / 2) < Math.abs(best.x - pageWidth / 2))) {
      best = { x, crossing };
    }
  }
  if (!best || best.crossing > items.length * 0.02) return [frags];
  const left = items.filter((f) => f.x + f.w <= best!.x + 1);
  const right = items.filter((f) => f.x >= best!.x - 1);
  const proseLike = (side: Fragment[]) => side.length >= items.length * 0.2 && median(side.map((f) => f.w)) > pageWidth * 0.2;
  if (!proseLike(left) || !proseLike(right)) return [frags];
  return [left, right];
}

/** Turn the lines of one page into heading / paragraph / table blocks. */
export function linesToBlocks(lines: Line[], page: number, bodyHeight: number): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let table: string[][] = [];
  let prev: Line | null = null;

  const flushPara = () => {
    if (para.length) blocks.push({ kind: "text", text: para.join(" ").replace(/\s+/g, " ").trim(), page });
    para = [];
  };
  const flushTable = () => {
    if (table.length >= 2) blocks.push({ kind: "table", rows: table, page });
    else if (table.length === 1) para.push(table[0].join(" "));
    table = [];
  };

  for (const line of lines) {
    const gap = prev ? prev.y - line.y : 0;
    const bigGap = prev !== null && (gap > prev.h * 1.9 || gap < 0); // gap<0: column jump
    const isTableRow = line.cells.length >= 2;
    const text = line.cells.map((c) => c.text).join(" ");
    const isHeading = !isTableRow && line.h > bodyHeight * 1.15 && text.length < 120;

    if (isTableRow) {
      if (table.length === 0) flushPara();
      table.push(line.cells.map((c) => c.text));
    } else {
      flushTable();
      if (isHeading) {
        flushPara();
        blocks.push({ kind: "heading", text, page });
      } else {
        if (bigGap) flushPara();
        // Re-join words hyphenated across a line break.
        if (para.length && para[para.length - 1].endsWith("-") && /^[a-z]/.test(text)) {
          para[para.length - 1] = para[para.length - 1].slice(0, -1) + text;
        } else para.push(text);
      }
    }
    prev = line;
  }
  flushTable();
  flushPara();
  return blocks;
}

export async function parsePdf(data: Buffer): Promise<ParsedDocument> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const doc = await task.promise;

  const blocks: Block[] = [];
  const emptyPages: number[] = [];
  try {
    const pages: { lines: Line[]; width: number; pageNo: number }[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const frags: Fragment[] = [];
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const [, , c, d, e, f] = item.transform as number[];
        frags.push({ str: item.str, x: e, y: f, w: item.width, h: Math.abs(d) || Math.abs(c) || item.height || 10 });
      }
      const lines = splitColumns(frags, viewport.width).flatMap((col) => fragmentsToLines(col));
      if (lines.length === 0) emptyPages.push(p);
      pages.push({ lines, width: viewport.width, pageNo: p });
      page.cleanup();
    }
    const bodyHeight = median(pages.flatMap((pg) => pg.lines.map((l) => l.h))) || 10;
    for (const pg of pages) blocks.push(...linesToBlocks(pg.lines, pg.pageNo, bodyHeight));
  } finally {
    await task.destroy();
  }

  const warnings: string[] = [];
  if (emptyPages.length) {
    warnings.push(
      emptyPages.length === doc.numPages
        ? "No text could be extracted. This looks like a scanned PDF; OCR is not supported yet, so it can't be searched."
        : `No text on page${emptyPages.length > 1 ? "s" : ""} ${formatPages(emptyPages)} (scanned images or blank). Content there can't be searched.`,
    );
  }
  return { blocks, pageCount: doc.numPages, warnings };
}

function formatPages(pages: number[]): string {
  if (pages.length > 12) return `${pages.slice(0, 12).join(", ")} and ${pages.length - 12} more`;
  return pages.join(", ");
}
