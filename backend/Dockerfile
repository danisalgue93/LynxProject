# ── Stage 1: build ──────────────────────────────────────────────────────────
FROM node:20-alpine AS builder

WORKDIR /app

# Prisma's engines need OpenSSL, which Alpine does not ship by default.
RUN apk add --no-cache openssl

# Install dependencies first (layer cache)
# --legacy-peer-deps: the tolerance local installs and CI get from .npmrc, which
# is not in the image when `npm ci` runs. Without it `npm ci` stops on the
# @eslint/js 10 / eslint 9 peer mismatch and the image does not build (LYNX-012).
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --legacy-peer-deps

# Copy source and compile TypeScript
COPY tsconfig.json ./
COPY src ./src
COPY prisma ./prisma

# Generate Prisma client and compile
# --no-install: use the project's Prisma 6, never download another version.
RUN npx --no-install prisma generate && npm run build

# ── Stage 2: production image ────────────────────────────────────────────────
FROM node:20-alpine AS runner

# Security: run as non-root user
RUN addgroup -S lynx && adduser -S lynx -G lynx
# Prisma's engines need OpenSSL, which Alpine does not ship by default.
RUN apk add --no-cache openssl

WORKDIR /app

ENV NODE_ENV=production

# Install only production dependencies. `prisma` (the CLI) is one of them: this
# image runs `prisma generate` below and the compose `migrate` service runs
# `prisma migrate deploy`. As a dev dependency it was missing here, and npx then
# downloaded the newest Prisma, which does not accept this schema (LYNX-012).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --legacy-peer-deps

# Copy Prisma schema and generate client in runner context
COPY prisma ./prisma
RUN npx --no-install prisma generate

# Copy compiled output
COPY --from=builder /app/dist ./dist

# Switch to non-root
USER lynx

EXPOSE 4000

# Healthcheck so Docker / k8s knows when the container is ready
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD nc -z localhost 4000 || exit 1

CMD ["node", "dist/src/server.js"]
