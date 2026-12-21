# One image, three uses on Cloud Run (docs/DEPLOY_GCP.md): the `api` service runs
# dist/main.js, the `worker` pool runs dist/worker.js and the `migrate` job runs
# dist/cli/migrate.js. Cloud Run runs linux/amd64. Node runs as PID 1 and
# handles SIGTERM itself (Nest shutdown hooks). Cloud Run ignores HEALTHCHECK;
# the deploy sets its own probes on the same paths.

FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM deps AS build
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s \
  CMD wget -qO- http://127.0.0.1:3000/health/live || exit 1
CMD ["node", "dist/main.js"]
