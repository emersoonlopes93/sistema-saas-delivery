# syntax=docker/dockerfile:1
# Build from the monorepo root: docker build -f apps/api/Dockerfile .
FROM node:22-bookworm-slim AS build

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
WORKDIR /workspace

RUN corepack enable && corepack install --global pnpm@12.16.1

# The Docker context is intentionally the repository root so workspace:* dependencies
# are resolved from the locked workspace, not fetched as unpublished packages.
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm -r run build
RUN pnpm deploy --filter @saas/api --prod /opt/saas-api \
  && rm -rf /opt/saas-api/src /opt/saas-api/scripts /opt/saas-api/Dockerfile /opt/saas-api/.env.example /opt/saas-api/nest-cli.json /opt/saas-api/tsconfig.json \
  && find /opt/saas-api/dist -type f \( -name '*.test.*' -o -name '*.connected.*' -o -name '*.map' -o -name '*.d.ts' \) -delete

FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production
ENV PORT=3001
WORKDIR /app

COPY --from=build --chown=node:node /opt/saas-api ./
COPY --from=build --chown=node:node /workspace/scripts/infra-dev01-egress.cjs /workspace/scripts/infra-dev01-egress-loader.cjs ./maintenance/
COPY --from=build --chown=node:node /workspace/scripts/infra-dev01-inbox.cjs /workspace/scripts/infra-dev01-replay.cjs ./maintenance/
COPY --from=build --chown=node:node /workspace/scripts/infra-dev01-inbox-admin.cjs ./maintenance/

USER node
EXPOSE 3001

# The application has no root route; the global Nest prefix exposes this endpoint.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || '3001') + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "--require", "./maintenance/infra-dev01-egress-loader.cjs", "dist/main.js"]
