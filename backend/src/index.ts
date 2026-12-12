import { config } from "./config.js";
import { migrate } from "./db/migrate.js";
import { createApp } from "./app.js";
import { resumePending } from "./ingest/worker.js";
import { warmUp } from "./rag/embed.js";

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
  if (!process.env.ANTHROPIC_API_KEY) console.warn("WARNING: ANTHROPIC_API_KEY is not set; chat answers will fail until it is.");
  await warmUp();
  await resumePending();
  createApp().listen(config.port, () => console.log(`API listening on :${config.port}`));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
