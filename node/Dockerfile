FROM node:22-alpine AS builder
WORKDIR /workspace
COPY package.json ./package.json
COPY sdk/ ./sdk/
COPY packages/da-anchor/ ./packages/da-anchor/
COPY node/ ./node/
RUN npm install --workspace=sdk --workspace=packages/da-anchor --workspace=node --no-audit --no-fund
RUN npm run build --workspace=sdk && npm run build --workspace=packages/da-anchor && npm run build --workspace=node
RUN rm -rf /workspace/sdk/dist/test /workspace/packages/da-anchor/dist/test /workspace/packages/da-anchor/dist/esm/test /workspace/node/dist/test
RUN npm prune --omit=dev --workspace=sdk --workspace=packages/da-anchor --workspace=node

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000
RUN apk add --no-cache su-exec
COPY --chown=node:node --from=builder /workspace/package.json ./package.json
COPY --chown=node:node --from=builder /workspace/node_modules ./node_modules
COPY --chown=node:node --from=builder /workspace/sdk/dist ./sdk/dist
COPY --chown=node:node --from=builder /workspace/sdk/package.json ./sdk/package.json
COPY --chown=node:node --from=builder /workspace/packages/da-anchor/dist ./packages/da-anchor/dist
COPY --chown=node:node --from=builder /workspace/packages/da-anchor/package.json ./packages/da-anchor/package.json
COPY --chown=node:node --from=builder /workspace/node/dist ./node/dist
COPY --chown=node:node --from=builder /workspace/node/package.json ./node/package.json
COPY --chown=node:node node/entrypoint.sh /app/entrypoint.sh
RUN sed -i 's/\r$//' /app/entrypoint.sh && chmod +x /app/entrypoint.sh && mkdir -p /data && chown node:node /data
WORKDIR /app/node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD sh -c 'wget -qO- "http://127.0.0.1:${PORT:-4000}/health" || exit 1'
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["node", "dist/index.js"]
