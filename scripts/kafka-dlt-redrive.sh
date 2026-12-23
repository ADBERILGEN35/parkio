#!/usr/bin/env bash
# Wrapper for the Java Kafka DLT redrive tool. Dry-run is the default unless --execute is passed through.
#
#   scripts/kafka-dlt-redrive.sh <options>              builds and runs the tool here, against --bootstrap-servers
#   scripts/kafka-dlt-redrive.sh --in-docker <options>  runs the built tool in the Docker network of the stack,
#                                                       against kafka:9092
#
# --in-docker is for the production host: Kafka has no open port there, and Gradle has no JDK. It needs the libraries
# of `./gradlew :tools:dlt-redrive:installDist`, copied to the host (PARKIO_DLT_REDRIVE_LIB names the folder), and
# takes Java from the image of the notification-service container that is already there. Nothing is pulled.
# See docs/operations/dlq-redrive-runbook.md.
set -euo pipefail

if [ "${1:-}" != "--in-docker" ]; then
  cd "$(dirname "$0")/.."
  args="$(printf '%q ' "$@")"
  ./gradlew -q :tools:dlt-redrive:run --args="${args}"
  exit
fi
shift

fail() { echo "kafka-dlt-redrive: $*" >&2; exit 2; }

lib="${PARKIO_DLT_REDRIVE_LIB:-$(cd "$(dirname "$0")/.." && pwd)/tools/dlt-redrive/build/install/dlt-redrive/lib}"
[ -d "${lib}" ] || fail "no folder ${lib}: build it with ./gradlew :tools:dlt-redrive:installDist, copy it here and name it in PARKIO_DLT_REDRIVE_LIB"
case "${lib}" in /*) ;; *) fail "PARKIO_DLT_REDRIVE_LIB must be an absolute path" ;; esac
for option in "$@"; do
  case "${option}" in
    --bootstrap-servers | --bootstrap-servers=*) fail "--in-docker always uses kafka:9092; leave --bootstrap-servers out" ;;
  esac
done
image="$(docker inspect --type container --format '{{.Config.Image}}' parkio-notification-service-1)" \
  || fail "no container parkio-notification-service-1, whose image has the Java for the tool"

exec docker run --rm --pull never --no-healthcheck --network parkio-backend \
  --user 10001:10001 --read-only --tmpfs /tmp:exec --memory 384m --cap-drop ALL --security-opt no-new-privileges \
  --env PARKIO_OPERATOR --volume "${lib}:/opt/dlt-redrive:ro" --entrypoint java \
  "${image}" -Xmx192m -cp '/opt/dlt-redrive/*' com.parkio.tools.dltredrive.KafkaDltRedriveTool \
  --bootstrap-servers kafka:9092 "$@"
