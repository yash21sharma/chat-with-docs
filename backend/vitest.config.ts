import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 120_000,
    hookTimeout: 180_000,
    fileParallelism: false,
    env: {
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/chatdocs_test",
      UPLOAD_DIR: "./data/test-uploads",
      MODEL_CACHE_DIR: process.env.MODEL_CACHE_DIR ?? "./data/models",
      JWT_SECRET: "test-secret",
    },
  },
});
