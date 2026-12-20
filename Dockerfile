FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY apps/ui/package.json apps/ui/
COPY apps/chat/package.json apps/chat/
COPY apps/admin/package.json apps/admin/
COPY apps/docs/package.json apps/docs/
COPY apps/desktop/package.json apps/desktop/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile --filter api... --filter ui... --filter chat... --filter admin... --filter docs...
COPY apps/api apps/api
COPY apps/ui apps/ui
COPY apps/chat apps/chat
COPY apps/admin apps/admin
COPY apps/docs apps/docs
COPY packages/shared packages/shared
RUN pnpm -r --filter '!chat' --filter '!docs' build && CHAT_BASE=/chat/ pnpm --filter chat build && VITE_DOCS_PUBLIC=1 pnpm --filter docs build && pnpm --filter api --prod deploy --legacy /runtime

FROM node:22-bookworm-slim
WORKDIR /app
COPY --from=build --chown=node:node /runtime/node_modules apps/api/node_modules
COPY --from=build --chown=node:node /app/apps/api/dist apps/api/dist
COPY --from=build --chown=node:node /app/apps/api/db apps/api/db
COPY --from=build --chown=node:node /app/apps/api/package.json apps/api/package.json
COPY --chown=node:node infra/gcp-gpu/spot/control.mjs infra/gcp-gpu/spot/postgres.mjs infra/gcp-gpu/spot/locked.mjs infra/spot/
COPY --from=build --chown=node:node /app/apps/ui/dist apps/ui/dist
COPY --from=build --chown=node:node /app/apps/chat/dist apps/chat/dist
COPY --from=build --chown=node:node /app/apps/admin/dist apps/admin/dist
COPY --from=build --chown=node:node /app/apps/docs/dist apps/docs/dist
ADD https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem /app/ca/aws-rds-global.pem
RUN chmod 0755 /app/ca && chmod 0644 /app/ca/aws-rds-global.pem
USER node
ENV NODE_ENV=production
EXPOSE 8787
CMD ["sh", "-c", "node infra/spot/locked.mjs && node apps/api/dist/migrate.js && exec node apps/api/dist/index.js"]
