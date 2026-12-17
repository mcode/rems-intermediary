FROM node:24.24.0-alpine3.25 AS base

FROM base AS frontend-build
WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/index.html frontend/tsconfig*.json frontend/vite.config.ts ./
COPY frontend/public ./public
COPY frontend/src ./src
COPY docker/production/vite.config.mjs docker/production/browser-env.mjs ./
RUN npm run build -- --config vite.config.mjs

FROM base AS backend-build
WORKDIR /build/backend
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
COPY .env docker/production/defaults.cjs docker/production/use-patched-semver.cjs ./
RUN test -f src/rems-cds-hooks/resources/HookTypes.ts || \
    (echo 'Initialize the CDS Hooks submodule with git submodule update --init.' && exit 1)
RUN ./node_modules/.bin/tsc \
    && npm prune --omit=dev --no-audit --no-fund \
    && node use-patched-semver.cjs \
    && node defaults.cjs \
    && mkdir -p /runtime-root/rems-intermediary/rems-spl-files \
    && mkdir -m 0700 /runtime-root/tmp

COPY docker/production/strip-lint-dependencies.cjs ./
RUN node strip-lint-dependencies.cjs

FROM base AS runtime-files
RUN apk add --no-network alpine-baselayout-data \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
        /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* /usr/local/bin/docker-entrypoint.sh \
    && rm -f /usr/bin/wget \
    && apk del --no-network alpine-baselayout busybox busybox-binsh ssl_client

FROM scratch
COPY --from=runtime-files / /
COPY --from=backend-build --chown=node:node /runtime-root/ /
WORKDIR /rems-intermediary
COPY --from=backend-build /build/backend/dist ./dist
COPY --from=backend-build /build/backend/node_modules ./node_modules
COPY --from=backend-build /build/backend/production.env ./production.env
COPY --from=frontend-build /build/frontend/dist ./frontend/dist
COPY public ./public
COPY docker/production/backend.cjs docker/production/server.cjs docker/production/healthcheck.cjs ./

ENV NODE_ENV=production
USER node
EXPOSE 3003 9080
HEALTHCHECK --interval=30s --start-period=30s --timeout=5s --retries=3 \
    CMD ["/usr/local/bin/node", "--env-file=production.env", "healthcheck.cjs"]
CMD ["/usr/local/bin/node", "--env-file=production.env", "server.cjs"]
