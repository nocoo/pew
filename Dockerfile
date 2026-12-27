ARG NODE_VERSION=26.15.1
FROM node:${NODE_VERSION}-slim@sha256:733cc443cf6497f7bbaa3e522c0367f36a806b53713eae68cbc28bfbc5e8849b AS base

# Keep Bun for workspace installs/AOT compilation while pinning Node.js for Next.js build.
# Pin patch: floating oven/bun:1 broke frozen-lockfile across Bun minors.
COPY --from=oven/bun:1.5.0 /usr/local/bin/bun /usr/local/bin/bun
RUN node --version | grep -Eq '^v26\.15\.1$'

# --- Install dependencies ---
# Include all workspace package.json files so bun.lock stays consistent.
FROM base AS deps
WORKDIR /app
COPY package.json bun.lock ./
COPY packages/core/package.json packages/core/
COPY packages/cli/package.json packages/cli/
COPY packages/web/package.json packages/web/
COPY packages/worker/package.json packages/worker/
COPY packages/worker-read/package.json packages/worker-read/
RUN bun install --frozen-lockfile

# --- Build & AOT compile ---
FROM deps AS builder
COPY . .
RUN bun run --filter @pew/core build \
  && cd packages/web \
  && node ./node_modules/.bin/next build \
  && cd /app \
  && bun run scripts/fix-standalone-swc-helpers.ts --required \
  && rm -rf packages/web/.next/cache \
  && cp -a packages/web/.next/static packages/web/.next/standalone/packages/web/.next/static \
  && cp -a packages/web/public packages/web/.next/standalone/packages/web/public \
  && cp scripts/container-main.ts packages/web/.next/standalone/container-main.ts \
  && cd packages/web/.next/standalone \
  && bun build --compile --aot --trim \
    --no-compile-autoload-dotenv \
    --no-compile-autoload-bunfig \
    ./container-main.ts ./packages/web/server.js $(find packages/web/.next/server -name '*.js' | sort) \
    --asset packages/web/.next \
    --asset packages/web/public \
    --outfile /app/pew

# --- Production image ---
FROM gcr.io/distroless/cc-debian13:nonroot@sha256:147226966a55b5d45e282d5c504872f2b0abcc2ef2a3a7eba44f8e175f872bdd AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=7020
ENV HOSTNAME="0.0.0.0"

COPY --from=builder --chown=nonroot:nonroot /app/pew /app/pew

EXPOSE 7020

ENTRYPOINT ["/app/pew"]
