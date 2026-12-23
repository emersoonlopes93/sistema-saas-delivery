# syntax=docker/dockerfile:1
# Build from the monorepo root: docker build -f apps/api/Dockerfile .
FROM node:22-bookworm-slim AS build

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
WORKDIR /workspace

RUN corepack enable && corepack install --global pnpm@12.16.1

# Copia apenas os manifestos do workspace para preservar o cache do Docker quando apenas o código-fonte muda.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/driver-mobile/package.json ./apps/driver-mobile/package.json
COPY apps/merchant-mobile/package.json ./apps/merchant-mobile/package.json
COPY apps/merchant-web/package.json ./apps/merchant-web/package.json
COPY apps/platform-admin/package.json ./apps/platform-admin/package.json
COPY apps/print-agent/package.json ./apps/print-agent/package.json
COPY apps/storefront/package.json ./apps/storefront/package.json
COPY packages/auth/package.json ./packages/auth/package.json
COPY packages/config/package.json ./packages/config/package.json
COPY packages/contracts/package.json ./packages/contracts/package.json
COPY packages/database/package.json ./packages/database/package.json
COPY packages/permissions/package.json ./packages/permissions/package.json
COPY packages/tenant/package.json ./packages/tenant/package.json
COPY packages/ui/package.json ./packages/ui/package.json
COPY packages/utils/package.json ./packages/utils/package.json

RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
  pnpm install --filter @saas/api... --frozen-lockfile

# Copia apenas os pacotes compartilhados, a API e os scripts de manutenção necessários para o build.
COPY packages ./packages
COPY apps/api ./apps/api
COPY scripts ./scripts

RUN pnpm --filter @saas/api... run build
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
  pnpm deploy --filter @saas/api --prod /opt/saas-api \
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
