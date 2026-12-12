// Used at Docker build time to bake the embedding model into the image.
import { warmUp } from "./embed.js";
await warmUp();
console.log("Embedding model ready");
