# The portable Linux image of the Interborough host (COR-2272). Build it from the repository root:
#
#   docker build --platform linux/amd64 -f applications/interborough/Dockerfile -t interborough .
#
# The host listens on 127.0.0.1 only and has no sign-in, so publishing a port (`-p`) never reaches
# it. Run it in a network namespace that the proxy or tunnel in front of it shares: `--network host`,
# or a sidecar with `--network container:<name>`. Configuration and credentials arrive in the
# environment at run time (`docker run -e NAME`); no layer holds one.

# Bun 1.4.4, the version `packageManager` pins in the root package.json.
FROM oven/bun:1.4.4-slim@sha256:1846adf22496bd711036aae8be147e57bdebbaea2e5264e3e0b5af1db187d9a4 AS base
WORKDIR /app
# The host and its build identify the processes they own with `ps`, which the slim image lacks.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends procps \
  && rm -rf /var/lib/apt/lists/*

# The browser application, built with the development toolchain. Cinder's generated files, which the
# host's runtime panel builds read, are written into the source tree on the way.
FROM base AS build
COPY . .
RUN bun install --frozen-lockfile --ignore-scripts \
  && bun run --filter=@lostgradient/interborough build \
  && chmod -R a+rX applications/interborough/build \
  && find . -name node_modules -prune -exec rm -rf {} + \
  && find . -name .turbo -prune -exec rm -rf {} +

# The built tree with only what the host needs to run.
FROM base AS production
COPY --from=build /app .
RUN bun install --frozen-lockfile --ignore-scripts --production \
    --filter='@lostgradient/interborough...' \
  && rm -rf /root/.bun/install/cache

FROM base
ENV NODE_ENV=production
COPY --from=production /app .
USER bun
WORKDIR /app/applications/interborough
EXPOSE 7234
# Any answer short of a server error means the listener is up: hosted mode refuses a request that
# carries no identity, and that refusal is still the host answering.
HEALTHCHECK --interval=10s --timeout=5s --start-period=60s --retries=3 \
  CMD ["bun", "-e", "const response = await fetch(`http://127.0.0.1:${process.env.INTERBOROUGH_PORT || 7234}/host/status`); process.exit(response.status < 500 ? 0 : 1);"]
CMD ["bun", "src/host/supervisor.ts", "serve"]
