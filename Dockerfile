# syntax=docker/dockerfile:1

# LearnHarness web server in a container, for local use on one machine.
# Usage, limits and the security model: docs/docker.md

ARG NODE_VERSION=26

# ── Build: the same commands as CI and docs/development.md ──────────────────
FROM node:${NODE_VERSION}-bookworm-slim AS build
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1 \
	# Electron is a devDependency for the desktop shell. The server build
	# never launches it, so skip its binary download.
	ELECTRON_SKIP_BINARY_DOWNLOAD=1

COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

COPY . .
RUN --mount=type=cache,target=/root/.npm npm run plugins:setup
# build-server.mjs completes the standalone payload and refuses one that
# contains learning data or credentials.
RUN npm run build && node scripts/build-server.mjs

# ── Runtime: the standalone server plus Chromium for demo verification ──────
FROM node:${NODE_VERSION}-bookworm-slim AS runtime

RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates chromium fonts-dejavu-core fonts-liberation \
	&& rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
	NEXT_TELEMETRY_DISABLED=1 \
	# Listen on the container's interfaces. Publish the port on the host's
	# loopback only (compose.yaml does): browser-only mode has no login.
	HOSTNAME=0.0.0.0 \
	PORT=3000 \
	LH_DATA_DIR=/var/lib/learnharness/data \
	LH_AUTH_FILE=/var/lib/learnharness/auth.json \
	CHROME_PATH=/usr/bin/chromium \
	# Chromium needs writable config and cache directories, including when
	# the root filesystem is read-only (compose.yaml).
	XDG_CONFIG_HOME=/tmp/.config \
	XDG_CACHE_HOME=/tmp/.cache

WORKDIR /app
COPY --from=build --chown=node:node /src/.next/standalone ./

# Created with the runtime user's ownership so new volumes inherit it.
RUN install -d -o node -g node -m 0700 /var/lib/learnharness \
	&& install -d -o node -g node /home/node/notes

USER node
VOLUME ["/var/lib/learnharness"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
	CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/search').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

CMD ["node", "server.js"]
