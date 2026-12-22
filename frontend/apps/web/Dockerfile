# syntax=docker/dockerfile:1

# ---- build stage ----
FROM node:22-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75 AS build
WORKDIR /workspace

# Patch the bundled npm used in the build environment.
RUN npm install -g npm@11.20.0 --ignore-scripts

# pnpm via corepack (matches repo toolchain).
RUN corepack enable

COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
# pnpm reads every patch in patchedDependencies, even for a filtered install.
COPY frontend/patches ./patches
COPY frontend/packages ./packages
COPY frontend/apps/web ./apps/web

# The prior image did not copy frontend/.npmrc, so it used pnpm's isolated
# linker. Preserve that builder layout while keeping the workspace's hoisted
# linker for developer and CI installs. Install only the web dependency graph.
RUN corepack pnpm@11.18.0 --config.node-linker=isolated \
    --filter @parkio/web... install --frozen-lockfile

# Build-time public config (baked into the static bundle).
ARG VITE_API_BASE_URL
ARG VITE_APP_ENV=hosted-beta
ARG VITE_SMART_RETURN_ENABLED=true
ARG VITE_MAPTILER_KEY=
ARG VITE_MAPTILER_STYLE=streets-v2
ARG VITE_FRONTEND_ERROR_REPORTING=disabled
ARG VITE_WAITLIST_INTAKE_MODE=api
ARG VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED=false
ARG VITE_SMART_PARKING_ASSISTANT_ENABLED=false
ARG VITE_PUBLIC_EXPLORE_ENABLED=false
ARG VITE_REGISTRATION_MODE=closed
# D-F2: the web image registers the service worker (on). The undo is a release built with
# `unregister`: the bundle and /sw.js then remove the worker and its caches. `off` registers
# nothing. The image smoke check expects `on` (scripts/smoke-image.mjs --service-worker-mode).
ARG VITE_SERVICE_WORKER_MODE=on
# Optional post-build verify-bundle-env contracts (release / municipal-on candidates).
ARG VERIFY_REQUIRE_PUBLIC_EXPLORE=
ARG VERIFY_REQUIRE_MUNICIPAL=

ENV VITE_API_BASE_URL=$VITE_API_BASE_URL \
    VITE_APP_ENV=$VITE_APP_ENV \
    VITE_SMART_RETURN_ENABLED=$VITE_SMART_RETURN_ENABLED \
    VITE_MAPTILER_KEY=$VITE_MAPTILER_KEY \
    VITE_MAPTILER_STYLE=$VITE_MAPTILER_STYLE \
    VITE_FRONTEND_ERROR_REPORTING=$VITE_FRONTEND_ERROR_REPORTING \
    VITE_WAITLIST_INTAKE_MODE=$VITE_WAITLIST_INTAKE_MODE \
    VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED=$VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED \
    VITE_SMART_PARKING_ASSISTANT_ENABLED=$VITE_SMART_PARKING_ASSISTANT_ENABLED \
    VITE_PUBLIC_EXPLORE_ENABLED=$VITE_PUBLIC_EXPLORE_ENABLED \
    VITE_REGISTRATION_MODE=$VITE_REGISTRATION_MODE \
    VITE_SERVICE_WORKER_MODE=$VITE_SERVICE_WORKER_MODE \
    VERIFY_REQUIRE_PUBLIC_EXPLORE=$VERIFY_REQUIRE_PUBLIC_EXPLORE \
    VERIFY_REQUIRE_MUNICIPAL=$VERIFY_REQUIRE_MUNICIPAL

# Pre-build gate. A production-shaped build must never bake an empty required public value:
# src/config/env.ts validates during module evaluation, so the SPA throws before React
# mounts and every route renders blank while nginx still answers 200 (defect I11, rc5).
# Fail here instead. The validator reads values from process.env internally so the Docker
# RUN instruction never expands them into BuildKit's progress log.
RUN node apps/web/scripts/validate-build-env.mjs

# The immediately preceding layer completed a frozen install for this graph.
# pnpm 11's implicit pre-run check otherwise attempts an unfiltered reinstall
# against absent mobile manifests and rejects their unrelated lockfile peers.
RUN corepack pnpm@11.18.0 --config.verify-deps-before-run=false \
    --filter @parkio/web build

# Post-build gate: assert the emitted artifact itself carries non-empty required values and
# was built for the intended app env. This catches build-arg mis-wiring that the pre-build
# check cannot see, and it inspects the bundle rather than trusting the build inputs.
# Optional VERIFY_REQUIRE_* env contracts are set by release / municipal-on bake paths.
RUN set -e; \
    args="--dist apps/web/dist --app-env ${VITE_APP_ENV}"; \
    if [ "${VERIFY_REQUIRE_PUBLIC_EXPLORE}" = "true" ]; then \
      args="${args} --require-public-explore true"; \
    fi; \
    if [ "${VERIFY_REQUIRE_MUNICIPAL}" = "true" ]; then \
      args="${args} --require-municipal true"; \
    fi; \
    # shellcheck disable=SC2086 \
    node apps/web/scripts/verify-bundle-env.mjs ${args}

# Verified app links: /.well-known/assetlinks.json and /.well-known/apple-app-site-association, written
# beside the verified bundle (not part of it) only for the identity values given here. Without them the
# files are absent and nginx answers 404 for both paths. The values are public (a certificate
# fingerprint and a team id), so build arguments are fine. Declared after the build so that changing
# them does not rebuild the bundle.
ARG PARKIO_ANDROID_CERT_SHA256=
ARG PARKIO_APPLE_TEAM_ID=
ARG PARKIO_ANDROID_PACKAGE=dev.parkio.mobilev2
ARG PARKIO_IOS_BUNDLE_ID=dev.parkio.mobilev2
RUN node apps/web/scripts/render-app-links.mjs --out apps/web/dist/.well-known

# ---- runtime stage ----
# Index digest (all platforms) of nginx:1.30.9-alpine3.24, like the other base images; Dependabot
# proposes this form too. Its linux/amd64 image is sha256:e34b30a4e365 (Alpine 3.24.4; nginx
# 1.30.9-r1, njs and xslt modules 1.30.9).
# nginx 1.30.9 (stable, 09 Dec 2026) fixes CVE-2026-137663, -141128, -141132,
# -141133, -141135 and -141138, which affect 1.30.8. 1.30.8 fixed CVE-2026-132779 (TLS 1.3
# ssl_early_data; this server listens on plain HTTP only), and 1.30.7 fixed CVE-2026-121810,
# -123007 and -123633 (CRITICAL in nginx 1.30.5-r1). Stay on the stable line: Trivy does not
# flag vulnerable mainline tags, so a mainline base needs its own check against nginx.org.
FROM nginx:1.30.9-alpine3.24@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce AS runtime

ARG IMAGE_VERSION=0.0.1-SNAPSHOT
ARG IMAGE_REVISION=unknown
ARG IMAGE_CREATED=""
LABEL org.opencontainers.image.title="parkio-web" \
      org.opencontainers.image.description="Parkio hosted-beta static SPA (Vite build served by nginx)" \
      org.opencontainers.image.source="https://github.com/ADBERILGEN35/parkio" \
      org.opencontainers.image.url="https://github.com/ADBERILGEN35/parkio" \
      org.opencontainers.image.documentation="https://github.com/ADBERILGEN35/parkio/blob/master/README.md" \
      org.opencontainers.image.vendor="Parkio" \
      org.opencontainers.image.version="${IMAGE_VERSION}" \
      org.opencontainers.image.revision="${IMAGE_REVISION}" \
      org.opencontainers.image.created="${IMAGE_CREATED}"

# Floors for CVE-2026-93990 (libexpat 2.8.5-r0), CVE-2026-103111 (pcre2 10.49-r0; nginx
# links libpcre2) and CVE-2026-111497 (CRITICAL, #498; brotli-libs 1.2.1-r0). The nginx
# 1.30.5 digest installed older releases. The 1.30.7 digest already ships libexpat
# 2.10.0-r0, pcre2 10.49-r0 and brotli-libs 1.2.1-r0; the floors stay as a guard.
# The 1.30.7 digest also ships libssl3/libcrypto3 3.5.9-r0, libxml2 2.13.9-r2 and busybox,
# busybox-binsh and ssl_client 1.37.0-r31. Alpine 3.24 later fixed these HIGH CVEs:
# CVE-2026-107494 and CVE-2026-124709 in openssl 3.5.10-r0 (the latter from 3.5.9-r2);
# CVE-2026-11979 and CVE-2026-86138, -86139, -86140, -86142, -86143 and -86144 in libxml2
# 2.13.9-r5; CVE-2026-140044 in busybox 1.37.0-r32. nginx links OpenSSL, the xslt and njs
# modules link libxml2, and busybox provides /bin/sh and the HEALTHCHECK's wget.
RUN apk add --no-cache --upgrade 'libexpat>=2.8.5-r0' 'pcre2>=10.49-r0' 'brotli-libs>=1.2.1-r0' \
    'libssl3>=3.5.10-r0' 'libcrypto3>=3.5.10-r0' 'libxml2>=2.13.9-r5' \
    'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32'

# The CSP connect-src is rendered at container start from the deployment's origins (B9):
# the entrypoint sources 15-parkio-web-csp.envsh, then renders only PARKIO_WEB_CSP_* into the
# template. The stock default.conf is removed, so a failed render leaves no server, not a looser one.
ENV NGINX_ENVSUBST_FILTER=^PARKIO_WEB_CSP_
COPY frontend/apps/web/nginx.conf /etc/nginx/templates/default.conf.template
COPY frontend/apps/web/docker/15-parkio-web-csp.envsh /docker-entrypoint.d/15-parkio-web-csp.envsh
RUN chmod 0755 /docker-entrypoint.d/15-parkio-web-csp.envsh \
 && rm -f /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/apps/web/dist /usr/share/nginx/html
RUN find /usr/share/nginx/html -type d -exec chmod 0755 {} \; \
 && find /usr/share/nginx/html -type f -exec chmod 0644 {} \;

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1:80/ || exit 1
