FROM node:24-slim AS build
WORKDIR /app

COPY live-server/package.json ./live-server/package.json
RUN npm --prefix live-server install --no-audit --no-fund

COPY packages/shared ./packages/shared
COPY live-server ./live-server
RUN npm --prefix live-server run build

FROM node:24-slim AS runtime
WORKDIR /app/live-server
ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0
ENV BLOB_DIR=/data/blobs

COPY live-server/package.json ./package.json
RUN npm install --omit=dev --no-audit --no-fund && mkdir -p /data/blobs && chown -R node:node /data/blobs /app

COPY --from=build /app/live-server/dist ./dist

USER node
EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "dist/server.mjs"]
