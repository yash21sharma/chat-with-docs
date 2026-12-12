import { ApiError, GoogleGenAI } from "@google/genai";
import { LlmError, type GenerateOptions, type GenerateResult, type LlmProvider } from "./types.js";

const REFUSAL_REASONS = new Set(["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"]);

export function geminiProvider(apiKey: string, model: string): LlmProvider {
  const ai = new GoogleGenAI({ apiKey });
  return {
    name: `gemini:${model}`,
    async generate(opts: GenerateOptions): Promise<GenerateResult> {
      try {
        const stream = await ai.models.generateContentStream({
          model,
          contents: opts.messages.map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] })),
          config: {
            systemInstruction: opts.system,
            maxOutputTokens: opts.maxTokens,
            abortSignal: opts.signal,
            // Low temperature: we want faithful extraction from sources, not creativity.
            temperature: 0.2,
          },
        });
        let text = "";
        let refused = false;
        for await (const chunk of stream) {
          const finish = chunk.candidates?.[0]?.finishReason;
          if (chunk.promptFeedback?.blockReason || (finish && REFUSAL_REASONS.has(finish))) refused = true;
          const t = chunk.text ?? "";
          if (t) {
            text += t;
            opts.onDelta?.(t);
          }
        }
        return { text, refused: refused && text.trim() === "" ? true : refused };
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.status === 400 && /api key/i.test(err.message)) throw new LlmError("auth", err.message);
          if (err.status === 401 || err.status === 403) throw new LlmError("auth", err.message);
          if (err.status === 429) throw new LlmError("rate_limit", err.message);
          if (err.status >= 500) throw new LlmError("unavailable", err.message);
        }
        throw err;
      }
    },
  };
}
