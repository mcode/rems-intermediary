FROM node:24.24.0-alpine3.25 AS node-base

FROM node-base AS app
WORKDIR /rems-intermediary
COPY package.json package-lock.json ./
COPY frontend/package.json frontend/package-lock.json ./frontend/
RUN --mount=type=cache,target=/root/.npm \
    npm install --global npm@11.21.2 \
    && npm ci --no-audit --no-fund \
    && npm --prefix frontend ci --no-audit --no-fund
COPY --chown=node:node . .

FROM app AS build
RUN --mount=type=cache,target=/root/.npm \
    npm exec --offline -- tsc \
    && npm --prefix frontend run build -- --config vite.production.config.mts \
    && npm prune --omit=dev --offline --no-audit --no-fund \
    && mkdir -p rems-spl-files \
    && rm -rf node_modules/snyk node_modules/.bin/snyk \
    && rm -f node_modules/.package-lock.json

FROM node-base AS runtime-os
RUN mkdir -p /rems-intermediary/rems-spl-files \
    && chown node:node /rems-intermediary/rems-spl-files
# Retain Alpine package records for the files shipped by the official base.
RUN apk add --no-network --no-scripts alpine-baselayout-data \
    && rm -rf /usr/local/lib/node_modules /opt/yarn-* \
    && rm -f /usr/local/bin/corepack /usr/local/bin/npm /usr/local/bin/npx \
        /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/docker-entrypoint.sh \
    && apk del --no-network --no-scripts alpine-baselayout busybox busybox-binsh ssl_client
RUN ["node", "-e", "const fs = require('node:fs'); fs.mkdirSync('/tmp', { recursive: true }); fs.chmodSync('/tmp', 0o1777)"]

FROM scratch
COPY --from=runtime-os / /
WORKDIR /rems-intermediary
COPY --from=build --chown=node:node /rems-intermediary/.env /rems-intermediary/dockerRunnerProd.cjs ./
COPY --from=build --chown=node:node /rems-intermediary/dist ./dist
COPY --from=build --chown=node:node /rems-intermediary/public ./public
COPY --from=build --chown=node:node /rems-intermediary/rems-spl-files ./rems-spl-files
COPY --from=build --chown=node:node /rems-intermediary/node_modules ./node_modules
COPY --from=build --chown=node:node /rems-intermediary/frontend/dist ./frontend/dist
USER node
HEALTHCHECK --interval=45s --start-period=45s --timeout=10m --retries=10 \
    CMD ["node", "dockerRunnerProd.cjs", "healthcheck"]
EXPOSE 3003 9080
CMD ["node", "dockerRunnerProd.cjs"]
