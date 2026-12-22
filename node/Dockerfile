FROM node:22-alpine AS builder
WORKDIR /workspace
COPY package.json ./package.json
COPY sdk/ ./sdk/
COPY node/ ./node/
RUN npm install --workspace=sdk --workspace=node --no-audit --no-fund
RUN npm run build --workspace=sdk && npm run build --workspace=node

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000
COPY --from=builder /workspace/package.json ./package.json
COPY --from=builder /workspace/node_modules ./node_modules
COPY --from=builder /workspace/sdk/dist ./sdk/dist
COPY --from=builder /workspace/sdk/package.json ./sdk/package.json
COPY --from=builder /workspace/node/dist ./node/dist
COPY --from=builder /workspace/node/package.json ./node/package.json
RUN mkdir -p /data && chown -R node:node /app /data
USER node
WORKDIR /app/node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD sh -c 'wget -qO- "http://127.0.0.1:${PORT:-4000}/health" || exit 1'
CMD ["node", "dist/index.js"]
