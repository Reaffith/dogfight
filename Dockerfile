# Lab 8: the game in one image — the Node server and the built client it serves.
#   docker build -t dogfight --build-arg GIT_SHA=$(git rev-parse --short HEAD) --build-arg APP_VERSION=$(git describe --tags) .
#   docker run --rm -p 8080:8080 dogfight
# the runtime is plain Alpine plus the node binary from the same Alpine release: no npm, no yarn,
# no corepack in the final image (they are in node:22-alpine, and an image can't shrink by deleting
# files a lower layer already has)
ARG NODE_IMAGE=node:22-alpine3.22
ARG RUNTIME_IMAGE=alpine:3.22

# ---------------------------------------------------------------- 1. build: everything, dev tools too
FROM ${NODE_IMAGE} AS build
WORKDIR /app
# the manifests first: this layer (and npm ci) is reused until a dependency changes
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY client/package.json client/
COPY server/package.json server/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json tsconfig.json ./
COPY shared shared
COPY server server
COPY client client
ARG GIT_SHA=dev
ARG APP_VERSION=dev
# the client's version stamp (vite.config.ts reads them; there is no .git in here)
RUN GIT_SHA=$GIT_SHA APP_VERSION=$APP_VERSION npm run build -w client
# a clean, production-only install for the runtime stage: no Vite, no TypeScript, no test tools
RUN rm -rf node_modules \
 && npm ci --omit=dev --workspace=server --workspace=shared --no-audit --no-fund

# ---------------------------------------------------------------- 2. runtime: only what runs
FROM ${RUNTIME_IMAGE} AS runtime
# node needs the C++ runtime; the user is the official image's `node` (uid 1000), not root
RUN apk add --no-cache libstdc++ \
 && addgroup -g 1000 node \
 && adduser -u 1000 -G node -s /bin/sh -D node
COPY --from=build /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
# root owns the files, the process runs as `node` and can't change them; it writes only /tmp
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/shared/package.json shared/
COPY --from=build /app/shared/src shared/src
COPY --from=build /app/server/package.json server/
COPY --from=build /app/server/src server/src
COPY --from=build /app/client/dist client/dist
ARG GIT_SHA=dev
ARG APP_VERSION=dev
ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    LOG_DIR=/tmp/replays \
    GIT_SHA=$GIT_SHA \
    APP_VERSION=$APP_VERSION
USER node
EXPOSE 8080
# the platform and `docker ps` see a frozen or broken process; node itself does the check (no curl here)
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
STOPSIGNAL SIGTERM
# exec form, node itself as PID 1: SIGTERM from `docker stop` reaches the server, which shuts down
# gracefully (Lab 8). `npm start` here would put npm in between, and npm does not pass it on.
CMD ["node", "server/src/main.ts"]
