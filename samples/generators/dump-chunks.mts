// Copy into backend/ and run: npx tsx dump-chunks.mts <file>  (prints parser warnings and chunks as the app stores them)
import { readFileSync } from "node:fs";
import { detectType, parseDocument } from "./src/ingest/parse.ts";
import { chunkBlocks } from "./src/ingest/chunk.ts";
const f = process.argv[2];
const data = readFileSync(f);
const doc = await parseDocument(detectType(f.split("/").pop()!, data)!, data);
console.log("pages", doc.pageCount, "warnings", JSON.stringify(doc.warnings));
for (const c of chunkBlocks(doc.blocks)) console.log(`--- #${c.ordinal} ${c.kind} p${c.pageStart}-${c.pageEnd} [${c.heading}]\n${c.content}`);
