import { config } from "./config.js";
import { migrate } from "./db/migrate.js";
import { createApp } from "./app.js";
import { resumePending } from "./ingest/worker.js";
import { warmUp } from "./rag/embed.js";
import { llmConfigured } from "./rag/llm/index.js";

async function main() {
  for (let attempt = 1; ; attempt++) {
    try {
      await migrate();
      break;
    } catch (err) {
      if (attempt >= 30) throw err;
      console.log(`waiting for database (${attempt})...`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  if (!llmConfigured()) console.warn(`WARNING: no API key for LLM provider "${config.llmProvider}"; chat answers will fail until it is set.`);
  await warmUp();
  await resumePending();
  // HOST lets the single-container deploy keep the API on localhost; default is all interfaces.
  const host = process.env.HOST ?? "0.0.0.0";
  createApp().listen(config.port, host, () => console.log(`API listening on ${host}:${config.port}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
