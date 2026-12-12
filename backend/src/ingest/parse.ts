import { parseDocx } from "./docx.js";
import { parsePdf } from "./pdf.js";
import { parseText } from "./text.js";
import type { ParsedDocument } from "./types.js";

export const SUPPORTED_EXTENSIONS = [".pdf", ".docx", ".txt", ".md"] as const;

export function detectType(filename: string, data: Buffer): "pdf" | "docx" | "text" | null {
  const lower = filename.toLowerCase();
  // Check magic bytes, not just the extension.
  if (data.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (lower.endsWith(".docx") && data[0] === 0x50 && data[1] === 0x4b) return "docx";
  if ((lower.endsWith(".txt") || lower.endsWith(".md")) && !data.subarray(0, 8192).includes(0)) return "text";
  return null;
}

export async function parseDocument(kind: "pdf" | "docx" | "text", data: Buffer): Promise<ParsedDocument> {
  switch (kind) {
    case "pdf":
      return parsePdf(data);
    case "docx":
      return parseDocx(data);
    case "text":
      return parseText(data);
  }
}
