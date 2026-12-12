import Anthropic from "@anthropic-ai/sdk";
import { LlmError, type GenerateOptions, type GenerateResult, type LlmProvider } from "./types.js";

export function anthropicProvider(model: string): LlmProvider {
  const client = new Anthropic(); // reads ANTHROPIC_API_KEY
  return {
    name: `anthropic:${model}`,
    async generate(opts: GenerateOptions): Promise<GenerateResult> {
      try {
        const stream = client.beta.messages.stream(
          {
            model,
            max_tokens: opts.maxTokens,
            output_config: { effort: opts.effort === "low" ? "low" : "medium" },
            system: opts.system,
            messages: opts.messages.map((m) => ({ role: m.role, content: m.content })),
            // If a safety classifier declines, let the API retry on its default fallback model.
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
          },
          { signal: opts.signal },
        );
        if (opts.onDelta) stream.on("text", opts.onDelta);
        const final = await stream.finalMessage();
        const text = final.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
        return { text, refused: final.stop_reason === "refusal" };
      } catch (err) {
        if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) throw new LlmError("auth", err.message);
        if (err instanceof Anthropic.RateLimitError) throw new LlmError("rate_limit", err.message);
        if (err instanceof Anthropic.APIConnectionError || err instanceof Anthropic.InternalServerError) throw new LlmError("unavailable", err.message);
        throw err;
      }
    },
  };
}
