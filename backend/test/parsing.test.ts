import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { detectType, parseDocument } from "../src/ingest/parse.js";
import { chunkBlocks } from "../src/ingest/chunk.js";
import { fragmentsToLines } from "../src/ingest/pdf.js";

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, "fixtures", name));
async function chunksOf(name: string) {
  const data = fixture(name);
  const parsed = await parseDocument(detectType(name, data)!, data);
  return { parsed, chunks: chunkBlocks(parsed.blocks) };
}

describe("PDF extraction", () => {
  it("keeps a table as rows of cells, with the header row, on the right page", async () => {
    const { chunks } = await chunksOf("pricing.pdf");
    const table = chunks.find((c) => c.kind === "table");
    expect(table).toBeDefined();
    expect(table!.content.split("\n")[0]).toBe("Plan | Monthly price | Seats | Support");
    expect(table!.content).toContain("Pro | $49 | 10 | Email and chat");
    expect(table!.pageStart).toBe(1);
    expect(table!.heading).toBe("Plans");
  });

  it("records page numbers for prose", async () => {
    const { chunks, parsed } = await chunksOf("pricing.pdf");
    expect(parsed.pageCount).toBe(2);
    const refund = chunks.find((c) => c.content.includes("full refund"));
    expect(refund?.pageStart).toBe(2);
    expect(refund?.heading).toBe("Refunds");
  });

  it("reads two-column pages column by column instead of interleaving lines", async () => {
    const { chunks } = await chunksOf("two-column.pdf");
    const all = chunks.map((c) => c.content).join("\n");
    expect(all).not.toContain(" | ");
    expect(all).toContain("lived on the island for more than a century");
    expect(all.indexOf("left column")).toBeLessThan(all.indexOf("right column"));
  });

  it("ignores whitespace fragments when finding cell gaps", () => {
    const lines = fragmentsToLines([
      { str: "Plan", x: 90, y: 600, w: 20, h: 10 },
      { str: " ", x: 110, y: 600, w: 80, h: 10 },
      { str: "Price", x: 190, y: 600, w: 25, h: 10 },
    ]);
    expect(lines[0].cells.map((c) => c.text)).toEqual(["Plan", "Price"]);
  });
});

describe("other formats", () => {
  it("keeps DOCX tables", async () => {
    const { chunks } = await chunksOf("handbook.docx");
    expect(chunks.find((c) => c.kind === "table")?.content).toBe("Leave type | Days per year\nSick leave | 10\nParental leave | 90");
  });

  it("rejects files whose content doesn't match a supported type", () => {
    expect(detectType("evil.pdf", Buffer.from("MZ\x90\x00 not a pdf"))).toBeNull();
    expect(detectType("notes.txt", Buffer.from([0x41, 0x00, 0x42]))).toBeNull();
  });
});

describe("chunking", () => {
  it("splits long tables between rows and repeats the header in every piece", () => {
    const rows = [["Code", "Description", "Amount"], ...Array.from({ length: 200 }, (_, i) => [`C${i}`, `Line item number ${i} for the quarterly report`, `$${i * 10}`])];
    const chunks = chunkBlocks([{ kind: "table", rows, page: 3 }]);
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) {
      expect(c.content.startsWith("Code | Description | Amount\n")).toBe(true);
      expect(c.content.length).toBeLessThan(1600);
      expect(c.pageStart).toBe(3);
    }
    const allRows = chunks.flatMap((c) => c.content.split("\n").slice(1));
    expect(allRows).toHaveLength(200);
  });

  it("splits long prose with a small overlap", () => {
    const sentence = "The quick brown fox jumps over the lazy dog near the riverbank. ";
    const chunks = chunkBlocks([{ kind: "text", text: sentence.repeat(80), page: 1 }]);
    expect(chunks.length).toBeGreaterThan(2);
    for (const c of chunks) expect(c.content.length).toBeLessThanOrEqual(1900);
  });
});
