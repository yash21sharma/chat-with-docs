import mammoth from "mammoth";
import { parse, type HTMLElement } from "node-html-parser";
import type { Block, ParsedDocument } from "./types.js";

/** DOCX -> HTML (mammoth) -> blocks. Going through HTML keeps tables as rows and cells. */
export async function parseDocx(data: Buffer): Promise<ParsedDocument> {
  const { value: html } = await mammoth.convertToHtml({ buffer: data });
  const root = parse(html);
  const blocks: Block[] = [];
  const text = (el: HTMLElement) => el.textContent.replace(/\s+/g, " ").trim();

  const walk = (el: HTMLElement) => {
    for (const child of el.childNodes) {
      if (!(child as HTMLElement).tagName) continue;
      const node = child as HTMLElement;
      const tag = node.tagName.toLowerCase();
      if (/^h[1-6]$/.test(tag)) {
        const t = text(node);
        if (t) blocks.push({ kind: "heading", text: t, page: null });
      } else if (tag === "table") {
        const rows = node
          .querySelectorAll("tr")
          .map((tr) => tr.querySelectorAll("td,th").map(text))
          .filter((r) => r.some((c) => c.length > 0));
        if (rows.length) blocks.push({ kind: "table", rows, page: null });
      } else if (tag === "ul" || tag === "ol") {
        for (const li of node.querySelectorAll("li")) {
          const t = text(li);
          if (t) blocks.push({ kind: "text", text: `• ${t}`, page: null });
        }
      } else if (tag === "p") {
        const t = text(node);
        if (t) blocks.push({ kind: "text", text: t, page: null });
      } else {
        walk(node);
      }
    }
  };
  walk(root);
  return { blocks, pageCount: null, warnings: [] };
}
