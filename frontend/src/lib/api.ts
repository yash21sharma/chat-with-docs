export interface User {
  id: string;
  email: string;
}

export interface Version {
  id: string;
  versionNo: number;
  filename: string;
  status: "queued" | "processing" | "ready" | "failed" | "superseded";
  error: string | null;
  pageCount: number | null;
  chunkCount: number | null;
  warnings: string[];
  sizeBytes: number;
  createdAt: string;
  readyAt: string | null;
}

export interface DocumentItem {
  id: string;
  title: string;
  currentVersionId: string | null;
  createdAt: string;
  updatedAt: string;
  versions: Version[];
}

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

export type Grounding = "grounded" | "not_found" | "unverified" | "redacted" | "error" | null;

export interface Message {
  id: string;
  role: "user" | "assistant";
  content: string;
  citations: Citation[];
  grounding: Grounding;
  createdAt: string;
}

export interface Conversation {
  id: string;
  title: string;
  updatedAt: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const base = "/api";
const csrf = { "X-Requested-With": "chatdocs" };

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.method && init.method !== "GET") for (const [k, v] of Object.entries(csrf)) headers.set(k, v);
  if (init.body && typeof init.body === "string") headers.set("Content-Type", "application/json");
  const res = await fetch(base + path, { ...init, headers, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export interface StreamHandlers {
  onStatus?: (s: { stage: string; searchQuery?: string }) => void;
  onDelta?: (text: string) => void;
  onFinal?: (m: Message) => void;
  onError?: (error: string, m?: Message) => void;
}

/** POST a question and read the server-sent events it streams back. */
export async function ask(conversationId: string, content: string, documentIds: string[] | undefined, h: StreamHandlers, signal?: AbortSignal) {
  const res = await fetch(`${base}/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: { ...csrf, "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify({ content, documentIds }),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    h.onError?.(data.error ?? `Request failed (${res.status})`);
    return;
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let idx;
    while ((idx = buf.indexOf("\n\n")) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      const event = /^event: (.*)$/m.exec(raw)?.[1];
      const dataLine = /^data: (.*)$/m.exec(raw)?.[1];
      if (!event || !dataLine) continue;
      const data = JSON.parse(dataLine);
      if (event === "status") h.onStatus?.(data);
      else if (event === "delta") h.onDelta?.(data.text);
      else if (event === "final") h.onFinal?.(data.message);
      else if (event === "error") h.onError?.(data.error, data.message ?? undefined);
    }
  }
}
