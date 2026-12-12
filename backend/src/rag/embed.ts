import { config } from "../config.js";

/**
 * Local embeddings (bge-small-en-v1.5, 384 dims, quantised ONNX) run inside the API process.
 * Why local: document text never leaves our infrastructure for embedding, no second vendor
 * key is needed to run the app, and the model is baked into the Docker image so there is no
 * download at runtime. Trade-off: weaker than the best hosted embedding models, English-centric.
 */

// bge models expect this instruction in front of queries (not passages).
const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

type Extractor = (texts: string[], opts: { pooling: "cls"; normalize: boolean }) => Promise<{ tolist(): number[][] }>;
let extractorPromise: Promise<Extractor> | null = null;

async function getExtractor(): Promise<Extractor> {
  if (!extractorPromise) {
    extractorPromise = (async () => {
      const { pipeline, env } = await import("@huggingface/transformers");
      env.cacheDir = config.modelCacheDir;
      env.allowRemoteModels = process.env.ALLOW_MODEL_DOWNLOAD !== "false";
      // EMBED_THREADS caps ONNX Runtime's thread pool. By default it starts one thread per host
      // core, which on a fractional-CPU host (Render free: 0.1 CPU on a many-core machine) starves
      // the request-handling thread so the whole API stops answering while a document is embedded.
      const threads = Number(process.env.EMBED_THREADS) || undefined;
      const p = await pipeline("feature-extraction", config.embeddingModel, {
        dtype: "q8",
        ...(threads ? { session_options: { intraOpNumThreads: threads, interOpNumThreads: 1 } } : {}),
      });
      return p as unknown as Extractor;
    })().catch((err) => {
      extractorPromise = null;
      throw err;
    });
  }
  return extractorPromise;
}

// One passage per run. Batching pads every passage to the longest one, which made a 9-page PDF
// 4x slower on one CPU (2.4 s vs 0.6 s) and, on a 0.1-CPU host, held the event loop for ~19 s per
// batch so health checks failed and the host restarted the app mid-upload.
export async function embedPassages(texts: string[], batchSize = 1): Promise<number[][]> {
  const extractor = await getExtractor();
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    const res = await extractor(texts.slice(i, i + batchSize), { pooling: "cls", normalize: true });
    out.push(...res.tolist());
    // Let queued requests (chat, document list, health checks) run between batches.
    await new Promise((r) => setImmediate(r));
  }
  return out;
}

export async function embedQuery(text: string): Promise<number[]> {
  const extractor = await getExtractor();
  const res = await extractor([QUERY_PREFIX + text], { pooling: "cls", normalize: true });
  return res.tolist()[0];
}

export async function warmUp(): Promise<void> {
  await embedQuery("warm up");
}
