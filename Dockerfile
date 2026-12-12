# Single-container image for free hosting (Render free web service, or any host that runs one
# Docker container and gives it a PORT). Runs the Next.js web server on $PORT and the Express
# API on 127.0.0.1:4000 inside the same container, so there is one cold start, not two, and
# the API is never exposed publicly. Local development still uses docker-compose.yml.

FROM node:22-slim AS api-build
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./
RUN npm ci
COPY backend/tsconfig.json ./
COPY backend/src ./src
RUN npm run build
# Bake the embedding model into the image so the app never downloads it at runtime.
ENV MODEL_CACHE_DIR=/app/models
RUN node dist/rag/downloadModel.js && npm prune --omit=dev

FROM node:22-slim AS web-build
WORKDIR /app
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:22-slim
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    MODEL_CACHE_DIR=/app/api/models \
    ALLOW_MODEL_DOWNLOAD=false \
    DATA_DIR=/data \
    UPLOAD_DIR=/data/uploads \
    COOKIE_SECURE=true \
    EMBED_THREADS=1 \
    PORT=10000
WORKDIR /app
COPY --from=api-build /app/node_modules ./api/node_modules
COPY --from=api-build /app/dist ./api/dist
COPY --from=api-build /app/models ./api/models
COPY backend/package.json ./api/
COPY --from=web-build /app/.next/standalone ./web/
COPY --from=web-build /app/.next/static ./web/.next/static
COPY --from=web-build /app/public ./web/public
COPY deploy/start.mjs ./start.mjs
RUN mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 10000
CMD ["node", "start.mjs"]
