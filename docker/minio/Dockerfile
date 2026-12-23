# MinIO server and mc, built from source.
#
# Upstream stopped publishing community images and binaries, and archived minio/minio and minio/mc.
# - server: Chainguard's maintained fork, https://github.com/chainguard-forks/minio, its code unmodified
#   and one dependency raised below.
# - mc: the last upstream release, https://github.com/minio/mc, with the dependency versions below.
# Both are AGPLv3; LICENSE and CREDITS are in /licenses of each image.
#
# Build, check and publish: docs/operations/minio-upgrade-runbook.md
#   docker buildx build --platform linux/amd64 --target server -t parkio-minio:candidate docker/minio
#   docker buildx build --platform linux/amd64 --target mc -t parkio-mc:candidate docker/minio

FROM golang:1.27.5-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS source
RUN apk add --no-cache git
ENV CGO_ENABLED=0 GOTOOLCHAIN=local

FROM source AS build-server
ARG MINIO_RELEASE_TIME=2026-12-21T00-09-29Z
ARG MINIO_COMMIT=5202b624ab7ae8aea72f1eb8ec60040f5a176ab4
WORKDIR /src
RUN git init -q . \
 && git fetch -q --depth 1 https://github.com/chainguard-forks/minio "$MINIO_COMMIT" \
 && git checkout -q FETCH_HEAD \
 && test "$(git rev-parse HEAD)" = "$MINIO_COMMIT"
# CVE-2026-85280. Remove this once a release of the fork has it: https://github.com/chainguard-forks/minio/pull/71
RUN go get github.com/go-openapi/swag/yamlutils@v0.27.1
RUN MINIO_RELEASE=RELEASE go run buildscripts/gen-ldflags.go "$MINIO_RELEASE_TIME" > /tmp/ldflags \
 && go build -trimpath -tags kqueue -ldflags "$(cat /tmp/ldflags)" -o /out/minio .

FROM source AS build-mc
ARG MC_RELEASE_TIME=2025-08-13T08-35-41Z
ARG MC_COMMIT=7394ce0dd2a80935aded936b09fa12cbb3cb8096
WORKDIR /src
RUN git init -q . \
 && git fetch -q --depth 1 https://github.com/minio/mc "$MC_COMMIT" \
 && git checkout -q FETCH_HEAD \
 && test "$(git rev-parse HEAD)" = "$MC_COMMIT"
# Versions with the published fixes; upstream's go.mod stops at August 2025.
RUN go get \
      golang.org/x/crypto@v0.60.0 \
      golang.org/x/net@v0.64.0 \
      golang.org/x/sys@v0.50.0 \
      golang.org/x/term@v0.48.0 \
      golang.org/x/text@v0.44.0 \
      google.golang.org/grpc@v1.83.2 \
      github.com/klauspost/compress@v1.20.2 \
      github.com/prometheus/client_golang@v1.23.2 \
      github.com/prometheus/prometheus@v0.311.3
RUN MC_RELEASE=RELEASE go run buildscripts/gen-ldflags.go "$MC_RELEASE_TIME" > /tmp/ldflags \
 && go build -mod=mod -trimpath -tags kqueue -ldflags "$(cat /tmp/ldflags)" -o /out/mc .

# The scripts and compose need /bin/sh in both images, and curl for the server's health check.
FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS runtime
RUN apk upgrade --no-cache && apk add --no-cache ca-certificates-bundle curl

FROM runtime AS mc
COPY --from=build-mc /out/mc /usr/bin/mc
COPY --from=build-mc /src/LICENSE /src/CREDITS /licenses/
LABEL org.opencontainers.image.source="https://github.com/minio/mc" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"
ENTRYPOINT ["mc"]

FROM runtime AS server
COPY --from=build-server /out/minio /usr/bin/minio
COPY --from=build-server /src/dockerscripts/docker-entrypoint.sh /usr/bin/docker-entrypoint.sh
COPY --from=build-server /src/LICENSE /src/CREDITS /licenses/
# The file-based credential names of the upstream image.
ENV MINIO_ROOT_USER_FILE=access_key \
    MINIO_ROOT_PASSWORD_FILE=secret_key \
    MINIO_KMS_SECRET_KEY_FILE=kms_master_key \
    MINIO_CONFIG_ENV_FILE=config.env
LABEL org.opencontainers.image.source="https://github.com/chainguard-forks/minio" \
      org.opencontainers.image.licenses="AGPL-3.0-or-later"
EXPOSE 9000
VOLUME ["/data"]
ENTRYPOINT ["/usr/bin/docker-entrypoint.sh"]
CMD ["minio"]
