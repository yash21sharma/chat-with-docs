FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build
# Bake the embedding model into the image so the app never downloads it at runtime.
ENV MODEL_CACHE_DIR=/app/models
RUN node dist/rag/downloadModel.js && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production \
    MODEL_CACHE_DIR=/app/models \
    ALLOW_MODEL_DOWNLOAD=false \
    DATA_DIR=/data \
    UPLOAD_DIR=/data/uploads \
    PORT=4000
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/models ./models
COPY package.json ./
RUN mkdir -p /data && chown -R node:node /data
USER node
EXPOSE 4000
CMD ["node", "dist/index.js"]
