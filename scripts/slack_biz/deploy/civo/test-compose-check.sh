#!/usr/bin/env bash
# U09: unit tests for the slack-biz Compose integration check, without Docker or a network.
#   1. validate-compose-integration.sh's files_args/render: a missing or empty production file list
#      stops the check instead of rendering the extra -f files alone. The functions are taken from the
#      script itself; a fake docker records the arguments it receives.
#   2. select-compose-base.sh in throw-away git repositories: a pull request into api, a run on api
#      itself, a branch run, and an api→master merge whose tree equals api's.
#   3. app_pin_moves.py (U13): the only accepted image change is a move of one of the six host-built
#      app services from build-only to exactly its digest pin in the app pin file.
#   4. app_healthcheck_moves.py (#617): the only accepted healthcheck change is one of the ten app
#      services going from start_period 1m0s to exactly 3m0s, and only that key is compared away.
#   5. media_storage_account_move.py: the only accepted change of media-service's storage account is
#      the one from MinIO's root account to the account minio-setup creates.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="${COMPOSE_CHECK_SCRIPT:-$HERE/validate-compose-integration.sh}"
TMP="$(mktemp -d)"
trap 'rm -rf "${TMP:?}"' EXIT
fails=0
pass() { echo "PASS $*"; }
bad() { echo "FAIL $*"; fails=$((fails + 1)); }

echo "=== files_args / render ==="
sed -n '/^files_args() {/,/^}/p; /^render() {/,/^}/p' "$SCRIPT" >"$TMP/functions.sh"
grep -q '^render() {' "$TMP/functions.sh" || { echo "FAIL cannot extract render() from $SCRIPT"; exit 1; }
mkdir -p "$TMP/bin"
# render runs Compose under `env -i`, so the fake has its output path built in.
cat >"$TMP/bin/docker" <<SH
#!/usr/bin/env bash
printf '%s\\n' "\$@" >"$TMP/args"
echo '{}'
SH
chmod +x "$TMP/bin/docker"
run_render() { # ROOT -> exit code of render ROOT env out -f overlay.yml
  rm -f "$TMP/args"
  ( export PATH="$TMP/bin:$PATH"
    bash -c 'set -euo pipefail; source "$1"; render "$2" /dev/null "$3" -f overlay.yml' _ \
      "$TMP/functions.sh" "$1" "$TMP/out.json" ) 2>"$TMP/err"
}
mkdir -p "$TMP/listed/docker" "$TMP/missing/docker" "$TMP/empty/docker"
printf '# production files\ndocker/a.yml\r\n\ndocker/b.yml\n' >"$TMP/listed/docker/compose.production.files"
printf '# nothing listed\n\n' >"$TMP/empty/docker/compose.production.files"

if run_render "$TMP/listed" && [ "$(tr '\n' ' ' <"$TMP/args")" = "compose --env-file /dev/null -f $TMP/listed/docker/a.yml -f $TMP/listed/docker/b.yml -f overlay.yml config --format json " ]; then
  pass "a listed file set renders with every listed file, in order, before the extra -f"
else
  bad "a listed file set renders with every listed file, in order: $(tr '\n' ' ' <"$TMP/args" 2>/dev/null)"
fi
rc=0; run_render "$TMP/missing" || rc=$?
if [ "$rc" -ne 0 ] && [ ! -e "$TMP/args" ] && grep -q 'missing compose file list' "$TMP/err"; then
  pass "a missing compose.production.files stops the check before Compose runs (exit $rc)"
else
  bad "a missing compose.production.files stops the check before Compose runs (exit $rc, compose called: $([ -e "$TMP/args" ] && tr '\n' ' ' <"$TMP/args" || echo no))"
fi
rc=0; run_render "$TMP/empty" || rc=$?
if [ "$rc" -ne 0 ] && [ ! -e "$TMP/args" ] && grep -q 'lists no production compose files' "$TMP/err"; then
  pass "an empty file list stops the check before Compose runs (exit $rc)"
else
  bad "an empty file list stops the check before Compose runs (exit $rc)"
fi

echo "=== select-compose-base.sh ==="
SELECT="$HERE/select-compose-base.sh"
repo="$TMP/repo"
git init -q -b master "$repo"
g() { git -C "$repo" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false "$@"; }
commit() { echo "$1" >"$repo/f.txt"; g add f.txt; g commit -q -m "$1"; g rev-parse HEAD; }
A="$(commit a)"
g checkout -q -b api
B="$(commit b)"
g checkout -q -b feature
C="$(commit c)"
g checkout -q api
g merge -q --no-ff --no-edit feature
M="$(g rev-parse HEAD)"     # a pull request's merge commit: first parent B (api's tip before the merge)
g reset -q --hard "$B"      # api is still at B; M is only the checkout of the PR
select_base() { # REV -> chosen base on stdout, rc
  g checkout -q --detach "$1"
  ( cd "$repo" && bash "$SELECT" api ) 2>"$TMP/select.err"
}
expect_base() { # NAME REV EXPECTED
  local got rc=0
  got="$(select_base "$2")" || rc=$?
  if [ "$rc" -eq 0 ] && [ "$got" = "$3" ]; then pass "$1 → $(cut -c1-8 <<<"$3")"; else bad "$1: expected $(cut -c1-8 <<<"$3"), got '${got:-}' (exit $rc) $(cat "$TMP/select.err")"; fi
}
expect_base "a pull request into api compares with api's tip" "$M" "$B"
expect_base "a run on api itself compares with the previous api commit" "$B" "$A"
expect_base "a run on a branch compares with its merge-base with api" "$C" "$B"
# An api→master merge whose tree equals api's: no independent base, so the check fails closed.
g checkout -q master
g merge -q --no-ff --no-edit api
U="$(g rev-parse HEAD)"
rc=0; select_base "$U" >/dev/null || rc=$?
if [ "$rc" -ne 0 ] && grep -q 'same tree as the candidate' "$TMP/select.err"; then
  pass "an api→master merge with api's tree fails closed (exit $rc)"
else
  bad "an api→master merge with api's tree fails closed (exit $rc)"
fi
# The previous selection, for the record: base_ref empty or master → origin/api, which on api itself
# is the candidate (U09 defect 1).
if [ "$(g rev-parse "api^{tree}")" = "$(g rev-parse "$B^{tree}")" ]; then
  pass "(before) the old rule picks api for a run on api: the candidate's own tree"
fi

echo "=== U13 app pin moves (app_pin_moves.py) ==="
if python3 -B - "$HERE" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
from app_pin_moves import SERVICES, accepted_moves

def pin(svc, n=1):
    return f"ghcr.io/adberilgen35/parkio/{svc}@sha256:{n:064x}"

def pin_file(images):
    return "name: parkio\n\nservices:\n" + "\n".join(f"  {s}:\n    image: {i}\n" for s, i in images.items())

built = {"build": {"context": ".."}}
base = {s: dict(built) for s in SERVICES}
base["parking-service"] = {"image": pin("parking-service"), "build": {"context": ".."}}
good = {s: pin(s) for s in SERVICES}
head = {s: dict(built, image=good[s]) for s in SERVICES}
head["parking-service"] = dict(base["parking-service"])
results = []
def case(name, got, want):
    results.append(got == want)
    print(("PASS " if got == want else "FAIL ") + name + ("" if got == want else f": got {got}"))

case("each of the six moves from build-only to exactly its pin", accepted_moves(base, head, pin_file(good)), good)
other = dict(head, **{"user-service": dict(built, image=pin("user-service", 2))})
case("a head image that is not the pin file's is not accepted",
     sorted(accepted_moves(base, other, pin_file(good))), sorted(s for s in SERVICES if s != "user-service"))
pinned_base = dict(base, **{"user-service": dict(built, image=pin("user-service", 3))})
case("a base that already names an image (a later pin change) is not accepted",
     "user-service" in accepted_moves(pinned_base, head, pin_file(good)), False)
not_built = dict(base, **{"user-service": {}})
case("a base service that does not build is not accepted",
     "user-service" in accepted_moves(not_built, head, pin_file(good)), False)
seventh = dict(good, **{"parking-service": pin("parking-service", 4)})
head7 = dict(head, **{"parking-service": dict(built, image=pin("parking-service", 4))})
case("a service outside the six is never accepted", "parking-service" in accepted_moves(base, head7, pin_file(seventh)), False)
tag = dict(good, **{"user-service": "ghcr.io/adberilgen35/parkio/user-service:sha-abc"})
headtag = dict(head, **{"user-service": dict(built, image=tag["user-service"])})
case("a tag instead of a digest is not accepted", "user-service" in accepted_moves(base, headtag, pin_file(tag)), False)
foreign = dict(good, **{"user-service": f"ghcr.io/someone/parkio/user-service@sha256:{1:064x}"})
headf = dict(head, **{"user-service": dict(built, image=foreign["user-service"])})
case("another registry path is not accepted", "user-service" in accepted_moves(base, headf, pin_file(foreign)), False)
twice = pin_file(good) + "  user-service:\n    image: " + good["user-service"] + "\n"
case("a pin file naming a service twice is not accepted", "user-service" in accepted_moves(base, head, twice), False)
case("no pin file accepts nothing", accepted_moves(base, head, ""), {})
sys.exit(0 if all(results) else 1)
PY
then
  pass "U13 app pin moves: accepted only for the exact build-only -> pin-file digest move of the six"
else
  bad "U13 app pin moves"
fi

echo "=== N-17 infra pin moves (infra_pin_moves.py) ==="
if python3 -B - "$HERE" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
from infra_pin_moves import accepted_moves

def pin(repo, n=1):
    return f"{repo}@sha256:{n:064x}"

def pin_file(images):
    # Mirror the real overlay: merge key may sit between the service key and image.
    return "name: parkio\n\nservices:\n" + "\n".join(
        f"  {s}:\n    <<: *infra-pin\n    image: {i}\n" for s, i in images.items())

base = {
    "postgres-auth": {"image": "postgres:16-alpine"},
    "redis": {"image": "redis:7-alpine"},
    "caddy": {"image": "caddy:2.8-alpine"},
    "minio": {"image": "ghcr.io/adberilgen35/parkio/minio@sha256:" + "a" * 64},
}
good = {
    "postgres-auth": pin("postgres"),
    "redis": pin("redis"),
    "caddy": pin("caddy"),
}
head = {
    "postgres-auth": {"image": good["postgres-auth"], "pull_policy": "never"},
    "redis": {"image": good["redis"], "pull_policy": "never"},
    "caddy": {"image": good["caddy"], "pull_policy": "never"},
    "minio": dict(base["minio"], pull_policy="never"),
}
results = []
def case(name, got, want):
    results.append(got == want)
    print(("PASS " if got == want else "FAIL ") + name + ("" if got == want else f": got {got}"))

case("mutable tags move to exactly the infra pin file digests",
     accepted_moves(base, head, pin_file(good)), good)
other = dict(head, **{"redis": {"image": pin("redis", 2)}})
case("a head image that is not the pin file's is not accepted",
     "redis" in accepted_moves(base, other, pin_file(good)), False)
pinned_base = dict(base, **{"redis": {"image": pin("redis", 3)}})
case("a base that already names a digest (later pin change) is not accepted",
     "redis" in accepted_moves(pinned_base, head, pin_file(good)), False)
case("minio is not an infra image move (already digest-pinned)",
     "minio" in accepted_moves(base, head, pin_file(good)), False)
twice = pin_file(good) + "  redis:\n    image: " + good["redis"] + "\n"
case("a pin file naming a service twice is not accepted",
     "redis" in accepted_moves(base, head, twice), False)
tag = dict(good, redis="redis:7.4-alpine")
case("a pin that is a tag is not accepted",
     "redis" in accepted_moves(base, dict(head, redis={"image": tag["redis"]}), pin_file(tag)), False)
case("no pin file accepts nothing", accepted_moves(base, head, ""), {})
sys.exit(0 if all(results) else 1)
PY
then
  pass "N-17 infra pin moves: accepted only for mutable-tag -> pin-file digest"
else
  bad "N-17 infra pin moves"
fi

echo "=== infra pin changes (infra_pin_moves.py, accepted_upgrades) ==="
if python3 -B - "$HERE" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
from infra_pin_moves import accepted_moves, accepted_upgrades

def pin(repo, n):
    return f"{repo}@sha256:{n:064x}"

def pin_file(*services):
    # As in the real overlay: the merge key and the record sit between the service key and image.
    return "name: parkio\n\nservices:\n" + "\n".join(
        f"  {s}:\n    <<: *infra-pin\n" + (f"    # previous: {old}\n" if old else "") + f"    image: {new}"
        for s, old, new in services) + "\n"

old, new = pin("caddy", 1), pin("caddy", 2)
redis = pin("redis", 7)
base = {"caddy": {"image": old}, "redis": {"image": redis}}
head = {"caddy": {"image": new}, "redis": {"image": redis}}
recorded = pin_file(("redis", "", redis), ("caddy", old + " (2.8.4, now 2.11.9)", new))
results = []
def case(name, got, want):
    results.append(got == want)
    print(("PASS " if got == want else "FAIL ") + name + ("" if got == want else f": got {got}"))

case("a recorded change is accepted", accepted_upgrades(base, head, recorded), {"caddy": (old, new)})
case("the same change is not one of the N-17 moves", accepted_moves(base, head, recorded), {})
case("a change without a record is not accepted",
     accepted_upgrades(base, head, pin_file(("redis", "", redis), ("caddy", "", new))), {})
case("a base with another digest than the recorded one is not accepted",
     accepted_upgrades(dict(base, caddy={"image": pin("caddy", 3)}), head, recorded), {})
case("a base that names a tag is not accepted",
     accepted_upgrades(dict(base, caddy={"image": "caddy:2.8-alpine"}), head, recorded), {})
case("a head image that is not the pin is not accepted",
     accepted_upgrades(base, dict(head, caddy={"image": pin("caddy", 4)}), recorded), {})
other = pin("someone/caddy", 2)
case("another repository is not accepted",
     accepted_upgrades(base, dict(head, caddy={"image": other}), pin_file(("caddy", old, other))), {})
case("a record under another service is not accepted",
     accepted_upgrades(base, head, pin_file(("redis", old, redis), ("caddy", "", new))), {})
case("a pin that is a tag is not accepted",
     accepted_upgrades(base, dict(head, caddy={"image": "caddy:2.11.9"}), pin_file(("caddy", old, "caddy:2.11.9"))), {})
case("a pin without tag and digest is not accepted",
     accepted_upgrades(base, dict(head, caddy={"image": "caddy"}), pin_file(("caddy", old, "caddy"))), {})
case("two records of one service are not accepted",
     accepted_upgrades(base, head, recorded.replace("    # previous: ", f"    # previous: {pin('caddy', 3)}\n    # previous: ")), {})
case("a pin file naming the service twice is not accepted",
     accepted_upgrades(base, head, recorded + f"  caddy:\n    image: {new}\n"), {})
case("after the change nothing is left to accept", accepted_upgrades(head, head, recorded), {})
case("the way back needs its own record", accepted_upgrades(head, base, pin_file(("caddy", old, new))), {})
case("the way back is accepted with its own record",
     accepted_upgrades(head, base, pin_file(("caddy", new + " (2.11.9, back to 2.8.4)", old))), {"caddy": (new, old)})
case("no pin file accepts nothing", accepted_upgrades(base, head, ""), {})
sys.exit(0 if all(results) else 1)
PY
then
  pass "infra pin changes: accepted only from the digest the pin file records to exactly its pin"
else
  bad "infra pin changes"
fi

echo "=== #617 app healthcheck start period (app_healthcheck_moves.py) ==="
if python3 -B - "$HERE" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
from app_healthcheck_moves import SERVICES, accepted_moves, without_start_period

def svc(start_period, **health):
    check = {"test": ["CMD", "curl", "-fsS", "http://localhost:8081/actuator/health/readiness"],
             "interval": "15s", "timeout": "5s", "retries": 5, "start_period": start_period}
    check.update(health)
    return {"image": "parkio/app:test", "healthcheck": check}

base = {s: svc("1m0s") for s in SERVICES}
base["clamav"] = svc("1m0s")
head = {s: svc("3m0s") for s in SERVICES}
head["clamav"] = svc("3m0s")
results = []
def case(name, got, want):
    results.append(got == want)
    print(("PASS " if got == want else "FAIL ") + name + ("" if got == want else f": got {got}"))

case("each of the ten app services moves from 1m0s to exactly 3m0s",
     sorted(accepted_moves(base, head)), sorted(SERVICES))
case("the same move on a service outside the ten is not accepted",
     "clamav" in accepted_moves(base, head), False)
case("another head value is not accepted",
     "auth-service" in accepted_moves(base, dict(head, **{"auth-service": svc("4m0s")})), False)
case("a base already at 3m0s (a later change) is not accepted",
     "auth-service" in accepted_moves(dict(base, **{"auth-service": svc("3m0s")}),
                                      dict(head, **{"auth-service": svc("4m0s")})), False)
case("a service without a healthcheck is not accepted",
     "auth-service" in accepted_moves(dict(base, **{"auth-service": {"image": "parkio/app:test"}}), head), False)
moves = accepted_moves(base, head)
case("an accepted move compares equal once start_period is left out",
     without_start_period(base, moves)["auth-service"] == without_start_period(head, moves)["auth-service"], True)
other = dict(head, **{"auth-service": svc("3m0s", interval="30s")})
case("another healthcheck change with the move still differs",
     without_start_period(base, accepted_moves(base, other))["auth-service"]
     == without_start_period(other, accepted_moves(base, other))["auth-service"], False)
case("leaving out start_period does not change the input",
     base["auth-service"]["healthcheck"]["start_period"], "1m0s")
case("a service outside the moves keeps its start_period",
     without_start_period(base, moves)["clamav"]["healthcheck"].get("start_period"), "1m0s")
sys.exit(0 if all(results) else 1)
PY
then
  pass "#617 app healthcheck start period: accepted only for 1m0s -> 3m0s on the ten app services"
else
  bad "#617 app healthcheck start period"
fi

echo "=== media-service storage account (media_storage_account_move.py) ==="
if python3 -B - "$HERE" <<'PY'
import copy, sys
sys.path.insert(0, sys.argv[1])
from media_storage_account_move import accepted, without_move

def stack(media, setup, mem_limit, script):
    root = {"MINIO_ROOT_USER": "root", "MINIO_ROOT_PASSWORD": "root-pw"}
    return {
        "minio": {"environment": dict(root)},
        "minio-setup": {"environment": {**root, **setup}, "entrypoint": ["/bin/sh", "-c", script],
                        "mem_limit": str(mem_limit << 20), "read_only": True},
        "media-service": {"environment": {"PARKIO_MEDIA_STORAGE_ACCESS_KEY": media[0],
                                          "PARKIO_MEDIA_STORAGE_SECRET_KEY": media[1],
                                          "PARKIO_MEDIA_BUCKET": "parkio-media"}},
    }

def changed(services, service, key, value):
    services = copy.deepcopy(services)
    target = services[service]["environment"] if key.isupper() else services[service]
    target[key] = value
    return services

base = stack(("root", "root-pw"), {}, 64, "old")
head = stack(("media", "media-pw"), {"MINIO_MEDIA_USER": "media", "MINIO_MEDIA_PASSWORD": "media-pw"}, 128, "new")
results = []
def case(name, got, want):
    results.append(got == want)
    print(("PASS " if got == want else "FAIL ") + name)

case("root to the account minio-setup creates is accepted", accepted(base, head), True)
case("an accepted move compares equal without its keys", without_move(base) == without_move(head), True)
case("leaving out the keys does not change the input", base["minio-setup"]["mem_limit"], str(64 << 20))
case("a later change (the base knows the account) is not accepted", accepted(head, head), False)
case("the way back to root is not accepted", accepted(head, base), False)
case("a pair minio-setup does not create is not accepted",
     accepted(base, changed(head, "media-service", "PARKIO_MEDIA_STORAGE_SECRET_KEY", "other")), False)
case("root's name for the new account is not accepted",
     accepted(base, changed(changed(head, "media-service", "PARKIO_MEDIA_STORAGE_ACCESS_KEY", "root"),
                            "minio-setup", "MINIO_MEDIA_USER", "root")), False)
case("another memory limit is not accepted",
     accepted(base, changed(head, "minio-setup", "mem_limit", str(256 << 20))), False)
for service, key, value in (("media-service", "PARKIO_MEDIA_BUCKET", "other"),
                            ("minio-setup", "MINIO_ROOT_PASSWORD", "other"),
                            ("minio-setup", "read_only", False)):
    other = changed(head, service, key, value)
    case(f"another change with the move still differs: {service} {key}",
         accepted(base, other) and without_move(base) != without_move(other), True)
sys.exit(0 if all(results) else 1)
PY
then
  pass "media-service storage account: accepted only from root to the account minio-setup creates"
else
  bad "media-service storage account"
fi

echo "=== memory limit of caddy (edge_memory_move.py) ==="
if python3 -B - "$HERE" <<'PY'
import sys
sys.path.insert(0, sys.argv[1])
from edge_memory_move import accepted, without_limit

def stack(mebibytes, **other):
    limit = {} if mebibytes is None else {"mem_limit": str(mebibytes << 20)}
    return {"caddy": {"image": "caddy:test", "cpus": 0.5, **limit, **other}, "web": {"mem_limit": str(64 << 20)}}

base, head = stack(96), stack(256)
results = []
def case(name, got, want):
    results.append(got == want)
    print(("PASS " if got == want else "FAIL ") + name)

case("96 MiB to 256 MiB is accepted", accepted(base, head), True)
case("the accepted change compares equal without the limit", without_limit(base) == without_limit(head), True)
case("leaving out the limit does not change the input", base["caddy"]["mem_limit"], str(96 << 20))
case("the limit of another service stays in the comparison", without_limit(base)["web"], base["web"])
case("another new limit is not accepted", accepted(base, stack(512)), False)
case("no limit at all is not accepted", accepted(base, stack(None)), False)
case("another old limit is not accepted", accepted(stack(128), head), False)
case("a later change is not accepted", accepted(head, head), False)
case("the way back is not accepted", accepted(head, base), False)
case("a stack without caddy is not accepted", accepted({}, head), False)
other = stack(256, cpus=1.0)
case("another change with this one still differs",
     accepted(base, other) and without_limit(base) != without_limit(other), True)
sys.exit(0 if all(results) else 1)
PY
then
  pass "memory limit of caddy: accepted only from 96 MiB to 256 MiB"
else
  bad "memory limit of caddy"
fi

if [ "$fails" -ne 0 ]; then
  echo "compose check tests: $fails FAILED"
  exit 1
fi
echo "compose check tests: PASS"
