# Pin base image digest in production releases, e.g. node:22-alpine@sha256:<digest>
# Note: entrypoint drops root -> node via su-exec (needs CHOWN/SETUID/SETGID caps when cap_drop: ALL is set).
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS builder
WORKDIR /workspace
COPY package.json package-lock.json* ./
COPY sdk/ ./sdk/
COPY packages/da-anchor/ ./packages/da-anchor/
COPY packages/agent-sdk/ ./packages/agent-sdk/
COPY node/ ./node/
RUN if [ -f package-lock.json ]; then \
      npm ci --workspace=sdk --workspace=packages/da-anchor --workspace=packages/agent-sdk --workspace=node --no-audit --no-fund; \
    else \
      npm install --workspace=sdk --workspace=packages/da-anchor --workspace=packages/agent-sdk --workspace=node --no-audit --no-fund; \
    fi
RUN npm run build --workspace=sdk && npm run build --workspace=packages/da-anchor && npm run build --workspace=packages/agent-sdk && npm run build --workspace=node
RUN rm -rf /workspace/sdk/dist/test /workspace/packages/da-anchor/dist/test /workspace/packages/da-anchor/dist/esm/test /workspace/packages/agent-sdk/dist/test /workspace/node/dist/test
RUN npm prune --omit=dev --workspace=sdk --workspace=packages/da-anchor --workspace=packages/agent-sdk --workspace=node
RUN mkdir -p /workspace/sdk/node_modules /workspace/packages/da-anchor/node_modules /workspace/packages/agent-sdk/node_modules /workspace/node/node_modules

# Pin base image digest in production releases, e.g. node:22-alpine@sha256:<digest>
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000
RUN apk add --no-cache su-exec
# Keep application code, node_modules, and entrypoint owned by root:root (read-only to `node` runtime user)
COPY --from=builder /workspace/package.json ./package.json
COPY --from=builder /workspace/node_modules ./node_modules
COPY --from=builder /workspace/sdk/dist ./sdk/dist
COPY --from=builder /workspace/sdk/node_modules ./sdk/node_modules
COPY --from=builder /workspace/sdk/package.json ./sdk/package.json
COPY --from=builder /workspace/packages/da-anchor/dist ./packages/da-anchor/dist
COPY --from=builder /workspace/packages/da-anchor/node_modules ./packages/da-anchor/node_modules
COPY --from=builder /workspace/packages/da-anchor/package.json ./packages/da-anchor/package.json
COPY --from=builder /workspace/packages/agent-sdk/dist ./packages/agent-sdk/dist
COPY --from=builder /workspace/packages/agent-sdk/node_modules ./packages/agent-sdk/node_modules
COPY --from=builder /workspace/packages/agent-sdk/package.json ./packages/agent-sdk/package.json
COPY --from=builder /workspace/node/dist ./node/dist
COPY --from=builder /workspace/node/node_modules ./node/node_modules
COPY --from=builder /workspace/node/package.json ./node/package.json
COPY node/entrypoint.sh /app/entrypoint.sh
RUN sed -i 's/\r$//' /app/entrypoint.sh && chmod 755 /app/entrypoint.sh && mkdir -p /data && chown node:node /data
WORKDIR /app/node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD sh -c 'wget -qO- "http://127.0.0.1:${PORT:-4000}/health" || exit 1'
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["node", "dist/index.js"]
