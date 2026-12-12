export type Block =
  | { kind: "heading"; text: string; page: number | null }
  | { kind: "text"; text: string; page: number | null }
  | { kind: "table"; rows: string[][]; page: number | null };

export interface ParsedDocument {
  blocks: Block[];
  pageCount: number | null;
  /** Human-readable problems the user should know about (e.g. scanned pages with no text). */
  warnings: string[];
}
