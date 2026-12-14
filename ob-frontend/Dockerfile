# Build with the ob-frontend directory as context:
#
#   docker build -t ob-frontend ob-frontend
#
# Every stage is Debian (glibc), so native modules installed here load in the
# runtime stage.

FROM node:24-bookworm AS base
# Matches the pnpm that wrote pnpm-lock.yaml (lockfileVersion 9.0).
RUN corepack enable && corepack prepare pnpm@9.15.5 --activate
WORKDIR /app

# Full install and build.
FROM base AS builder
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
# Read by react-router.config.ts at build time; see .env.example.
ARG ALLOWED_ACTION_ORIGINS
RUN pnpm run build

# Production dependencies only, in their own stage so dev dependencies never
# reach the runtime image.
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --prod --frozen-lockfile

FROM node:24-bookworm-slim AS runner
WORKDIR /app

COPY package.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
# build/client already contains public/, so public/ is not copied separately.
COPY --from=builder /app/build ./build

# Runtime configuration: Clerk keys, API_INTERNAL_URL and the Urai widget
# tokens are all read from process.env per request, so one image serves any
# environment. See .env.example. The one exception is ALLOWED_ACTION_ORIGINS,
# which is a build arg:
#   docker build --build-arg ALLOWED_ACTION_ORIGINS='**.example.com' ...
ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

USER node

# Node directly, not `pnpm start`: a package manager as PID 1 does not forward
# SIGTERM, so every stop would wait out podman's timeout and then be killed.
CMD ["node", "node_modules/@react-router/serve/bin.cjs", "./build/server/index.js"]
