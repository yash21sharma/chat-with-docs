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
      const p = await pipeline("feature-extraction", config.embeddingModel, { dtype: "q8" });
      return p as unknown as Extractor;
    })().catch((err) => {
      extractorPromise = null;
      throw err;
    });
  }
  return extractorPromise;
}

export async function embedPassages(texts: string[], batchSize = 16): Promise<number[][]> {
  const extractor = await getExtractor();
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    const res = await extractor(texts.slice(i, i + batchSize), { pooling: "cls", normalize: true });
    out.push(...res.tolist());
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
