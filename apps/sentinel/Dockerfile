FROM node:22-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/sentinel/package.json apps/sentinel/
RUN pnpm install --frozen-lockfile --filter @clabe402/sentinel...
COPY apps/sentinel apps/sentinel
RUN pnpm --filter @clabe402/sentinel build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/apps/sentinel/dist ./dist
COPY --from=build /app/apps/sentinel/package.json ./
COPY --from=build /app/node_modules ./node_modules
RUN mkdir -p /data
VOLUME /data
ENV SENTINEL_DATA_DIR=/data
CMD ["node", "dist/index.js"]