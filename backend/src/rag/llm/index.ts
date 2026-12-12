import { config } from "../../config.js";
import { anthropicProvider } from "./anthropic.js";
import { geminiProvider } from "./gemini.js";
import { LlmError, type LlmProvider } from "./types.js";

export * from "./types.js";

let provider: LlmProvider | null = null;

/**
 * Answer generation is behind a small adapter so the model vendor is a config choice.
 * Default: Gemini (has a free tier). Alternative: LLM_PROVIDER=anthropic.
 */
export function getLlm(): LlmProvider {
  if (provider) return provider;
  if (config.llmProvider === "anthropic") {
    if (!process.env.ANTHROPIC_API_KEY) throw new LlmError("auth", "ANTHROPIC_API_KEY is not set");
    provider = anthropicProvider(config.anthropicModel);
  } else {
    if (!config.geminiApiKey) throw new LlmError("auth", "GEMINI_API_KEY is not set");
    provider = geminiProvider(config.geminiApiKey, config.geminiModel);
  }
  return provider;
}

export function llmConfigured(): boolean {
  return config.llmProvider === "anthropic" ? !!process.env.ANTHROPIC_API_KEY : !!config.geminiApiKey;
}

/** Tests swap in a scripted provider so the chat pipeline can be exercised without a network call. */
export function setLlmForTests(p: LlmProvider | null): void {
  provider = p;
}
