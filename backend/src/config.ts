import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Local runs (`npm run dev`) read the repo-root .env, or backend/.env. Real environment variables
// win, and tests use their own settings from vitest.config.ts.
if (!process.env.VITEST) {
  for (const file of ["../.env", ".env"]) if (fs.existsSync(file)) process.loadEnvFile(file);
}

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

/**
 * Session-signing secret. Use JWT_SECRET if set; otherwise generate one on first boot and keep
 * it in the data directory, so a fresh install works with no setup and sessions survive restarts.
 */
function loadJwtSecret(): string {
  const fromEnv = process.env.JWT_SECRET;
  if (fromEnv && !fromEnv.startsWith("change-me")) {
    if (fromEnv.length < 32 && process.env.NODE_ENV === "production") throw new Error("JWT_SECRET must be at least 32 characters");
    return fromEnv;
  }
  const file = path.resolve(process.env.DATA_DIR ?? "./data", "jwt-secret");
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    const secret = crypto.randomBytes(48).toString("hex");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, secret, { mode: 0o600 });
    return secret;
  }
}
const jwtSecret = loadJwtSecret();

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
  geminiModel: process.env.GEMINI_MODEL ?? "gemini-3.5-flash",
  anthropicModel: process.env.ANTHROPIC_MODEL ?? "claude-opus-5-5",
  embeddingModel: process.env.EMBEDDING_MODEL ?? "Xenova/bge-small-en-v1.5",
  embeddingDim: 384,
  modelCacheDir: process.env.MODEL_CACHE_DIR ?? path.resolve("./data/models"),
  /** How many chunks we hand to the model per question. */
  topK: Number(process.env.RAG_TOP_K ?? 8),
};
