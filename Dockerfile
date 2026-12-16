# syntax=docker/dockerfile:1.7

ARG NODE_IMAGE=node:24-slim

# Stage 1: Base Node runtime
FROM ${NODE_IMAGE} AS base
WORKDIR /app

# Stage 2: Full workspace dependencies (dev + prod) for TypeScript and Vite builds
FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/package.json
COPY packages/graph/package.json ./packages/graph/package.json
COPY packages/export/package.json ./packages/export/package.json
COPY packages/policy/package.json ./packages/policy/package.json
COPY packages/release/package.json ./packages/release/package.json
COPY packages/mcp/package.json ./packages/mcp/package.json
COPY packages/server/package.json ./packages/server/package.json
COPY packages/web/package.json ./packages/web/package.json
COPY packages/cli/package.json ./packages/cli/package.json
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

# Stage 3: Production-only dependencies for runtime image
FROM base AS prod-deps
COPY package.json package-lock.json ./
COPY packages/core/package.json ./packages/core/package.json
COPY packages/graph/package.json ./packages/graph/package.json
COPY packages/export/package.json ./packages/export/package.json
COPY packages/policy/package.json ./packages/policy/package.json
COPY packages/release/package.json ./packages/release/package.json
COPY packages/mcp/package.json ./packages/mcp/package.json
COPY packages/server/package.json ./packages/server/package.json
COPY packages/web/package.json ./packages/web/package.json
COPY packages/cli/package.json ./packages/cli/package.json
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund

# Stage 4: Build frozen @bates/core contracts first
FROM deps AS build-core
COPY tsconfig.base.json tsconfig.json ./
COPY packages/core ./packages/core
RUN npx tsc -b packages/core

# Stage 5a: Build backend/CLI packages (isolated from packages/web changes)
FROM build-core AS build-backend
COPY packages/export ./packages/export
COPY packages/policy ./packages/policy
COPY packages/release ./packages/release
COPY packages/mcp ./packages/mcp
COPY packages/server ./packages/server
COPY packages/cli ./packages/cli
RUN npx tsc -b packages/cli

# Stage 5b: Build Web UI bundle in parallel (isolated from backend/CLI changes)
FROM build-core AS build-web
COPY packages/web ./packages/web
RUN npm run build:web

# Stage 6: Minimal hardened runtime image
FROM ${NODE_IMAGE} AS runtime
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends git tini ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    HOME=/data \
    BATES_HOST=0.0.0.0 \
    BATES_PORT=8767 \
    BATES_ALLOW_NON_LOOPBACK=1 \
    BATES_ALLOWED_HOSTS=lan \
    BATES_ALLOWED_ORIGINS=same-host \
    BATES_AUTH_TOKEN_DIR=/data/.bates \
    BATES_PROJECTS_FILE=/data/.bates/projects.json \
    BATES_NO_AUTO_UI=1

RUN mkdir -p /data/.bates/artifacts /workspaces \
  && chown -R node:node /app /data /workspaces

# Copy in strict least-volatile -> most-volatile order
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /app/package.json ./package.json
COPY --from=prod-deps --chown=node:node /app/packages/core/package.json ./packages/core/package.json
COPY --from=prod-deps --chown=node:node /app/packages/graph/package.json ./packages/graph/package.json
COPY --from=prod-deps --chown=node:node /app/packages/export/package.json ./packages/export/package.json
COPY --from=prod-deps --chown=node:node /app/packages/policy/package.json ./packages/policy/package.json
COPY --from=prod-deps --chown=node:node /app/packages/release/package.json ./packages/release/package.json
COPY --from=prod-deps --chown=node:node /app/packages/mcp/package.json ./packages/mcp/package.json
COPY --from=prod-deps --chown=node:node /app/packages/server/package.json ./packages/server/package.json
COPY --from=prod-deps --chown=node:node /app/packages/web/package.json ./packages/web/package.json
COPY --from=prod-deps --chown=node:node /app/packages/cli/package.json ./packages/cli/package.json
COPY --from=build-core --chown=node:node /app/packages/core/dist ./packages/core/dist
COPY --from=build-backend --chown=node:node /app/packages/export/dist ./packages/export/dist
COPY --from=build-backend --chown=node:node /app/packages/policy/dist ./packages/policy/dist
COPY --from=build-backend --chown=node:node /app/packages/release/dist ./packages/release/dist
COPY --from=build-backend --chown=node:node /app/packages/mcp/dist ./packages/mcp/dist
COPY --from=build-backend --chown=node:node /app/packages/server/dist ./packages/server/dist
COPY --from=build-backend --chown=node:node /app/packages/cli/dist ./packages/cli/dist
COPY --from=build-web --chown=node:node /app/packages/web/dist-web ./packages/web/dist-web

COPY --chown=node:node vendor/pstack ./vendor/pstack
USER node
VOLUME ["/data"]
EXPOSE 8767

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8767/api/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/app/packages/cli/dist/index.js", "serve", "--host", "0.0.0.0", "--port", "8767", "--db", "/data/.bates/bates.db", "--artifacts", "/data/.bates/artifacts", "--static-dir", "/app/packages/web/dist-web"]
