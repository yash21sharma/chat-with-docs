export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export interface GenerateOptions {
  system: string;
  messages: ChatTurn[];
  maxTokens: number;
  /** "low" for small utility calls (query rewriting), "normal" for answers. */
  effort: "low" | "normal";
  onDelta?: (text: string) => void;
  signal?: AbortSignal;
}

export interface GenerateResult {
  text: string;
  refused: boolean;
}

/** The only thing the RAG pipeline needs from a model vendor. */
export interface LlmProvider {
  name: string;
  generate(opts: GenerateOptions): Promise<GenerateResult>;
}

export type LlmErrorKind = "auth" | "rate_limit" | "unavailable" | "other";

export class LlmError extends Error {
  constructor(public kind: LlmErrorKind, message: string) {
    super(message);
  }
}
