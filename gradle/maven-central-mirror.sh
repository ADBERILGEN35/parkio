#!/usr/bin/env bash
# Lets the Gradle builds of a CI job ask Google's copy of Maven Central first:
#
#   bash gradle/maven-central-mirror.sh [DIRECTORY]
#
# It puts maven-central-mirror.init.gradle.kts, which says why, into init.d in DIRECTORY. That is the Gradle home of
# the runner (the default), or the build context from which gradle/image-build.sh sets up the Gradle home of an
# image build (scripts/ci/gradle_ro_dep_cache.py stage).
#
# Every job that restores a gradle-deps-* cache entry has to run it. Gradle keeps what it knows of a module per
# repository: a build without the copy finds nothing of what a build with it has saved, and asks Maven Central for
# every module again. The script is part of the key of these entries (**/*.gradle.kts).
#
# When the copy does not answer now, the job goes on without it, because Gradle would stop at its error.
set -euo pipefail

script="$(dirname "${BASH_SOURCE[0]}")/maven-central-mirror.init.gradle.kts"
home="${1:-${GRADLE_USER_HOME:-$HOME/.gradle}}"
copy="$(sed -nE 's/^val copyOfMavenCentral = "(.*)"$/\1/p' "$script")"

if curl -fsS --connect-timeout 5 --max-time 15 --retry 1 -o /dev/null "${copy:?}junit/junit/4.13.2/junit-4.13.2.pom"; then
  mkdir -p "$home/init.d"
  cp "$script" "$home/init.d/"
  echo "maven-central-mirror: Gradle asks $copy before Maven Central ($home/init.d)"
else
  echo "::notice::$copy does not answer, so Gradle reads Maven Central itself"
fi
