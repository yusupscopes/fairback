# syntax=docker/dockerfile:1

FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0 NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --parents apps/*/package.json packages/*/package.json ./

# The API, the worker and the migrations. tsx runs the TypeScript directly.
FROM base AS server
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
  pnpm install --frozen-lockfile --filter "@workspace/api..." --filter "@workspace/worker..."
COPY packages packages
COPY apps/api apps/api
COPY apps/worker apps/worker
ENV NODE_ENV=production
USER node

FROM base AS web-build
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter "web..."
COPY packages packages
COPY apps/web apps/web
# Stand-in values. The real ones are checked when the server starts.
RUN cd apps/web && DATABASE_URL=postgres://build@localhost/build STRIPE_SECRET_KEY=sk_test_build \
  node_modules/.bin/next build

FROM node:24-slim AS web
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=web-build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /app/apps/web/.next/static apps/web/.next/static
COPY --from=web-build --chown=node:node /app/apps/web/public apps/web/public
USER node
CMD ["node", "apps/web/server.js"]
