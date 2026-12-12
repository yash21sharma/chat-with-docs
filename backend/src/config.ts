import path from "node:path";

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

const jwtSecret = required("JWT_SECRET", process.env.NODE_ENV === "production" ? undefined : "dev-only-secret");
if (process.env.NODE_ENV === "production" && (jwtSecret.length < 32 || jwtSecret.startsWith("change-me"))) {
  throw new Error("JWT_SECRET must be a random string of at least 32 characters in production");
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: required("DATABASE_URL", "postgres://postgres:postgres@localhost:5432/chatdocs"),
  jwtSecret,
  cookieSecure: process.env.COOKIE_SECURE === "true",
  uploadDir: path.resolve(process.env.UPLOAD_DIR ?? "./data/uploads"),
  maxUploadBytes: Number(process.env.MAX_UPLOAD_MB ?? 25) * 1024 * 1024,
  /** "gemini" (default, has a free tier) or "anthropic". */
  llmProvider: (process.env.LLM_PROVIDER ?? "gemini").toLowerCase() as "gemini" | "anthropic",
  geminiApiKey: process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY ?? "",
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-flash-latest",
  anthropicModel: process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5",
  embeddingModel: process.env.EMBEDDING_MODEL ?? "Xenova/bge-small-en-v1.5",
  embeddingDim: 384,
  modelCacheDir: process.env.MODEL_CACHE_DIR ?? path.resolve("./data/models"),
  /** How many chunks we hand to the model per question. */
  topK: Number(process.env.RAG_TOP_K ?? 8),
};
