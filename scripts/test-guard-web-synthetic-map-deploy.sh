#!/usr/bin/env bash
# Regression tests for the production web map deploy guard (audit F-05):
#   scripts/guard-web-synthetic-map-deploy.sh, scripts/lib/web_bundle_map_config.py,
#   scripts/lib/web-map-guard.sh and its callers scripts/parkio-prod-compose.sh and
#   parkio_compose_up (scripts/lib/deploy-common.sh). The callers' conf.d check (B8b,
#   scripts/lib/web_conf_d_guard.py) is covered here too; its own tests are in
#   scripts/test-web-conf-d-guard.sh.
#
# Part A drives the real scripts with a fake `docker` on PATH (controlled image
# fixtures; every compose mutation is logged so "nothing started" is asserted).
# Part B builds tiny real images and runs the guard against the real daemon; it
# runs when docker is usable and is REQUIRED when PARKIO_GUARD_TEST_REQUIRE_DOCKER=1.
# No registry, provider or production system is contacted.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/web-map-guard-test.XXXXXX")"
REAL_PATH="$PATH"
TESTS=0
FAILED=0
trap 'rm -rf "$TMP"' EXIT

# N-05: parkio-prod-compose.sh mutating paths require a COMPLIANT volume plan when the
# Civo non-root overlay is on the file list. This suite asserts web-map / conf.d / API
# endpoint guards, not volume migration — supply a stub plan so the volume gate passes
# without calling the real Docker-backed migration tool or using break-glass.
cat >"$TMP/nonroot-volume-migration-compliant.sh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
project=""
services=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    plan) shift ;;
    --project) project="$2"; shift 2 ;;
    --service) services+=("$2"); shift 2 ;;
    *) echo "stub: bad arg $1" >&2; exit 2 ;;
  esac
done
[ -n "$project" ] || { echo "stub: missing project" >&2; exit 2; }
for s in "${services[@]}"; do
  echo "service=$s volume=$project/${s}-data target=1:1 readiness=ready status=COMPLIANT owners=\"1:1\""
done
STUB
chmod +x "$TMP/nonroot-volume-migration-compliant.sh"
export PARKIO_NONROOT_VOLUME_MIGRATION_SCRIPT="$TMP/nonroot-volume-migration-compliant.sh"
# N-17: this suite isolates the web map / conf.d / API guards with synthetic mutable
# fixture images. Provenance has its own regression (test-deploy-image-provenance.sh);
# skip it here so those fixtures are not double-gated.
export PARKIO_SKIP_IMAGE_PROVENANCE="I_ACCEPT_UNVERIFIED_IMAGE_PROVENANCE"

GOOD_KEY="nonsynthetic-fixture-4c1d9e"
BAD_MANIFEST="sha256:8d9bfca43d577afd62d20f7ffe3fcb2566fbf3bce9dbd758368562aec641487d"
BAD_CONFIG="sha256:985fd8a7684a63ea21cf10cbb36f8f2fc092b7d3f13ccbc8c18311380945f68c"
REPO="ghcr.io/adberilgen35/parkio/web"

pass() { TESTS=$((TESTS + 1)); echo "PASS $1"; }
bad() { TESTS=$((TESTS + 1)); FAILED=$((FAILED + 1)); echo "FAIL $1"; sed 's/^/     | /' "$TMP/out" "$TMP/err" 2>/dev/null | tail -n 20 || true; }

# ---------------------------------------------------------------------------
# Fake docker
# ---------------------------------------------------------------------------
FAKE="$TMP/fake"
mkdir -p "$FAKE/bin" "$FAKE/images" "$FAKE/roots"
cat >"$FAKE/bin/docker" <<'SH'
#!/usr/bin/env bash
# Minimal docker stand-in for guard tests. State lives under $FAKE_DOCKER_DIR.
d="$FAKE_DOCKER_DIR"
echo "$*" >>"$d/calls.log"
key() { printf '%s' "$1" | sha256sum | cut -c1-16; }
case "$1" in
  version) echo "${FAKE_DAEMON_PLATFORM:-linux/amd64}" ;;
  image)
    [ "$2" = "inspect" ] || exit 1
    f="$d/images/$(key "$3").json"
    [ -f "$f" ] || { echo "Error: No such image: $3" >&2; exit 1; }
    cat "$f"
    ;;
  create)
    id="${@: -1}"
    # A reference (repo@digest, tag) resolves to its image ID, as the daemon would.
    f="$d/images/$(key "$id").json"
    [ -f "$f" ] && id="$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))[0]["Id"])' "$f")"
    root="$d/roots/${id#sha256:}"
    [ -d "$root" ] || { echo "Error: No such image: $id" >&2; exit 1; }
    echo "cid-${id#sha256:}"
    ;;
  cp)
    src="${2%%:*}"; path="${2#*:}"
    root="$d/roots/${src#cid-}"
    if [ "$path" = /etc/nginx/templates/default.conf.template ] && [ -f "$d/cp-template-error" ]; then
      echo "Error response from daemon: permission denied" >&2; exit 1
    fi
    [ -e "$root$path" ] || { echo "Error: Could not find the file $path" >&2; exit 1; }
    tar -C "$root$(dirname "$path")" -cf - "$(basename "$path")"
    ;;
  rm) ;;
  save)
    out=""; img=""
    shift
    while [ "$#" -gt 0 ]; do
      case "$1" in
        -o|--output) out="${2:-}"; shift 2 ;;
        *) img="$1"; shift ;;
      esac
    done
    [ -n "$out" ] && [ -n "$img" ] || exit 1
    [ -f "$d/save-fail" ] && exit 1
    meta="$d/images/$(key "$img").save.json"
    [ -f "$meta" ] || exit 1
    python3 - "$meta" "$out" "$d/save-mismatch" "$d/save-nocfg" <<'PY'
import json, sys, tarfile, io
from pathlib import Path
meta = json.loads(Path(sys.argv[1]).read_text())
out = Path(sys.argv[2])
mismatch = Path(sys.argv[3]).exists()
nocfg = Path(sys.argv[4]).exists()
manifest = "sha256:0000000000000000000000000000000000000000000000000000000000000000" if mismatch else meta["manifest"]
config = "" if nocfg else meta["config"]
man_hex = manifest[7:]
cfg_hex = config[7:] if config.startswith("sha256:") else ""
manifest_obj = {"schemaVersion": 2, "mediaType": "application/vnd.oci.image.manifest.v1+json", "layers": []}
if config:
    manifest_obj["config"] = {"mediaType": "application/vnd.oci.image.config.v1+json", "digest": config, "size": 1}
index = {"schemaVersion": 2, "manifests": [{"mediaType": "application/vnd.oci.image.manifest.v1+json", "digest": manifest, "size": 1}]}
man_bytes = json.dumps(manifest_obj, separators=(",", ":")).encode()
idx_bytes = json.dumps(index, separators=(",", ":")).encode()
with tarfile.open(out, "w") as tf:
    def add(name, data):
        info = tarfile.TarInfo(name)
        info.size = len(data)
        tf.addfile(info, io.BytesIO(data))
    add("oci-layout", b'{"imageLayoutVersion":"1.0.0"}')
    add("index.json", idx_bytes)
    add("blobs/sha256/" + man_hex, man_bytes)
    if cfg_hex:
        add("blobs/sha256/" + cfg_hex, b"{}")
PY
    ;;
  compose)
    for a in "$@"; do
      if [ "$a" = "config" ]; then
        echo "$*" >>"$d/config.log"
        [ -f "$d/compose-fail" ] && exit 1
        cat "$d/compose-config.json"
        exit 0
      fi
    done
    echo "MUTATION $*" >>"$d/mutations.log"
    prev=""
    for a in "$@"; do
      if [ "$prev" = "-f" ] && [ "${a##*/}" = "web-binding.yml" ]; then
        echo "BINDING $(cat "$a")" >>"$d/mutations.log"
      fi
      prev="$a"
    done
    ;;
  *) exit 1 ;;
esac
SH
chmod +x "$FAKE/bin/docker"
export FAKE_DOCKER_DIR="$FAKE"

fake_reset() {
  rm -f "$FAKE"/calls.log "$FAKE"/config.log "$FAKE"/mutations.log "$FAKE"/compose-fail
  rm -f "$FAKE"/save-fail "$FAKE"/save-mismatch "$FAKE"/save-nocfg "$FAKE"/cp-template-error
  unset FAKE_DAEMON_PLATFORM || true
}

# bundle KIND ROOT: write a web root under ROOT/usr/share/nginx/html
bundle() {
  local kind="$1" html="$2/usr/share/nginx/html"
  mkdir -p "$html/assets"
  echo '<!doctype html><div id="root"></div>' >"$html/index.html"
  local env_pre='const e={BASE_URL:"/",DEV:!1,MODE:"production",PROD:!0,SSR:!1,VITE_API_BASE_URL:"https://api.parkio.dev/api/v1",VITE_APP_ENV:"hosted-beta",'
  case "$kind" in
    good) echo "${env_pre}VITE_MAPTILER_KEY:\"${GOOD_KEY}\",VITE_MAPTILER_STYLE:\"streets-v2\"};export{e};" >"$html/assets/index-a1.js" ;;
    # D-F4: the same valid bundle, built for the API on the web host.
    good-web-host) echo "${env_pre//api.parkio.dev/app.parkio.dev}VITE_MAPTILER_KEY:\"${GOOD_KEY}\",VITE_MAPTILER_STYLE:\"streets-v2\"};export{e};" >"$html/assets/index-a1.js" ;;
    # H2: the same valid bundle, built for the beta API.
    good-beta-api) echo "${env_pre//api.parkio.dev/api.beta.example.com}VITE_MAPTILER_KEY:\"${GOOD_KEY}\",VITE_MAPTILER_STYLE:\"streets-v2\"};export{e};" >"$html/assets/index-a1.js" ;;
    synthetic) echo "${env_pre}VITE_MAPTILER_KEY:\"ci-web-build-security-synthetic\"};" >"$html/assets/index-a1.js" ;;
    synthetic-suffixed) echo "${env_pre}VITE_MAPTILER_KEY:\"ci-web-build-security-synthetic-run42\"};" >"$html/assets/index-a1.js" ;;
    sentinel) echo "${env_pre}VITE_MAPTILER_KEY:\"SECRET_SENTINEL_MAPTILER_PUBLIC_KEY\"};" >"$html/assets/index-a1.js" ;;
    # U17 CL-F05R: example-env placeholders, the REPLACE_ME_ prefix, and a raw prefixed string.
    example-replace-me) echo "${env_pre}VITE_MAPTILER_KEY:\"REPLACE_ME_maptiler_public_key\"};" >"$html/assets/index-a1.js" ;;
    example-your-key) echo "${env_pre}VITE_MAPTILER_KEY:\"your_maptiler_key\"};" >"$html/assets/index-a1.js" ;;
    replace-me-prefixed) echo "${env_pre}VITE_MAPTILER_KEY:\"REPLACE_ME_custom_v2\"};" >"$html/assets/index-a1.js" ;;
    empty) echo "${env_pre}VITE_MAPTILER_KEY:\"\"};" >"$html/assets/index-a1.js" ;;
    missing-key) echo "${env_pre}VITE_MAPTILER_STYLE:\"streets-v2\"};" >"$html/assets/index-a1.js" ;;
    no-env) echo 'console.log("no inlined env here");' >"$html/assets/index-a1.js" ;;
    no-js) rm -rf "$html/assets" ;;
    conflicting)
      echo "${env_pre}VITE_MAPTILER_KEY:\"${GOOD_KEY}\"};" >"$html/assets/index-a1.js"
      echo "${env_pre}VITE_MAPTILER_KEY:\"another-nonsynthetic-7f\"};" >"$html/assets/chunk-b2.js"
      ;;
    raw-synthetic)
      echo "${env_pre}VITE_MAPTILER_KEY:\"${GOOD_KEY}\"};" >"$html/assets/index-a1.js"
      echo 'const k="ci-web-build-security-synthetic";' >"$html/assets/map-c3.js"
      ;;
    raw-replace-me)
      echo "${env_pre}VITE_MAPTILER_KEY:\"${GOOD_KEY}\"};" >"$html/assets/index-a1.js"
      echo 'const k="REPLACE_ME_tile_key";' >"$html/assets/map-c3.js"
      ;;
    no-html) rm -rf "$2/usr/share/nginx/html"; mkdir -p "$2/srv" ;;
    *) echo "unknown bundle kind $kind" >&2; exit 2 ;;
  esac
}

# image REF ID PLATFORM REPO_DIGESTS BUNDLE_KIND [OCI_CONFIG_DIGEST]
fake_image() {
  local ref="$1" id="$2" platform="$3" digests="$4" kind="$5" oci="${6:-}" k
  k="$(printf '%s' "$ref" | sha256sum | cut -c1-16)"
  python3 - "$id" "$platform" "$digests" "$oci" "$FAKE/images/$k.json" "$FAKE/images/$k.save.json" <<'PY'
import json, sys
from pathlib import Path
id_, platform, digests, oci, inspect_path, save_path = sys.argv[1:7]
os_, arch = platform.split("/", 1)
repo = [d for d in digests.split() if d]
known = set()
for rd in repo:
    known.add(rd.split("@", 1)[-1] if "@" in rd else rd)
payload = {"Id": id_, "Os": os_, "Architecture": arch, "RepoDigests": repo}
if id_ in known:
    payload["Descriptor"] = {
        "mediaType": "application/vnd.oci.image.manifest.v1+json",
        "digest": id_,
        "size": 1,
    }
Path(inspect_path).write_text(json.dumps([payload]))
if not oci:
    oci = id_ if id_ not in known else "sha256:" + ("c" * 64)
Path(save_path).write_text(json.dumps({"manifest": id_ if id_ in known else id_, "config": oci}))
PY
  rm -rf "$FAKE/roots/${id#sha256:}"
  mkdir -p "$FAKE/roots/${id#sha256:}"
  bundle "$kind" "$FAKE/roots/${id#sha256:}"
}

cfg_id() { printf 'sha256:%064d' "$1"; }
dig() { printf 'sha256:%s' "$(printf '%s' "$1" | sha256sum | cut -c1-64)"; }

# Rendered models carry web's VITE_API_BASE_URL build argument from the env, as the real ones do
# (hosted-beta.yml requires it). The fixture bundles bake this one (H2 API endpoint check).
PROD_API="https://api.parkio.dev/api/v1"
BETA_API="https://api.beta.example.com/api/v1"
PROD_WEB_API="https://app.parkio.dev/api/v1"

# compose_model_conf_d IMAGE: a web service with a tmpfs at /etc/nginx/conf.d (B8b)
compose_model_conf_d() {
  printf '{"services":{"gateway-service":{"image":"gw:1"},"web":{"image":"%s","build":{"args":{"VITE_API_BASE_URL":"%s"}},"tmpfs":["/etc/nginx/conf.d:size=1m,mode=755"]}}}\n' "$1" "$PROD_API" >"$FAKE/compose-config.json"
}

compose_model() { # compose_model IMAGE|-  (- = no web service)
  if [ "$1" = "-" ]; then
    echo '{"services":{"gateway-service":{"image":"gw:1"}}}' >"$FAKE/compose-config.json"
  else
    printf '{"services":{"gateway-service":{"image":"gw:1"},"web":{"image":"%s","build":{"args":{"VITE_API_BASE_URL":"%s"}}}}}\n' "$1" "$PROD_API" >"$FAKE/compose-config.json"
  fi
}

GUARD="$ROOT/scripts/guard-web-synthetic-map-deploy.sh"

guard() { # guard EXPECTED_RC NAME ARGS...
  local expected="$1" name="$2" rc
  shift 2
  set +e
  PATH="$FAKE/bin:$REAL_PATH" bash "$GUARD" "$@" >"$TMP/out" 2>"$TMP/err"
  rc=$?
  set -e
  if [ "$rc" -eq "$expected" ]; then pass "$name (exit $rc)"; else bad "$name: expected $expected, got $rc"; fi
}

assert_no_key_leak() {
  if grep -q "$GOOD_KEY" "$TMP/out" "$TMP/err"; then bad "$1: key value leaked to output"; else pass "$1: key value not printed"; fi
}

echo "=== Part A: guard, classifier and callers (fake docker) ==="

# Fixtures
GOOD_ID="$(cfg_id 1)"; GOOD_DIG="$(dig good)"
fake_image "$REPO@$GOOD_DIG" "$GOOD_ID" linux/amd64 "$REPO@$GOOD_DIG" good
# B8b: the same valid bundle in an image that renders /etc/nginx/conf.d at start (#198 on).
B9_ID="$(cfg_id 77)"; B9_DIG="$(dig b9)"
fake_image "$REPO@$B9_DIG" "$B9_ID" linux/amd64 "$REPO@$B9_DIG" good
mkdir -p "$FAKE/roots/${B9_ID#sha256:}/etc/nginx/templates"
echo 'server { listen 80; }' >"$FAKE/roots/${B9_ID#sha256:}/etc/nginx/templates/default.conf.template"
# F4: a synthetic-key bundle (the map guard refuses it) in an image that renders conf.d (#198 on).
SYN_B9_ID="$(cfg_id 78)"
fake_image "$REPO:synthetic-b9" "$SYN_B9_ID" linux/amd64 "" synthetic
mkdir -p "$FAKE/roots/${SYN_B9_ID#sha256:}/etc/nginx/templates"
echo 'server { listen 80; }' >"$FAKE/roots/${SYN_B9_ID#sha256:}/etc/nginx/templates/default.conf.template"
fake_image "$REPO:good-tag" "$GOOD_ID" linux/amd64 "$REPO@$GOOD_DIG" good
fake_image "$REPO:bad-config-alias" "$BAD_CONFIG" linux/amd64 "" synthetic
fake_image "$REPO:bad-manifest-alias" "$(cfg_id 2)" linux/amd64 "$REPO@$BAD_MANIFEST" good
fake_image "$REPO@$(dig mismatch)" "$(cfg_id 3)" linux/amd64 "$REPO@$(dig other)" good
fake_image "$REPO:arm" "$(cfg_id 4)" linux/arm64 "" good
n=10
for kind in synthetic synthetic-suffixed sentinel example-replace-me example-your-key replace-me-prefixed empty missing-key no-env no-js conflicting raw-synthetic raw-replace-me no-html; do
  n=$((n + 1))
  fake_image "$REPO:$kind" "$(cfg_id "$n")" linux/amd64 "" "$kind"
done
fake_image "local/parkio-web:sha-abc123" "$(cfg_id 30)" linux/amd64 "" good

# --- blocked identities -------------------------------------------------------
fake_reset
guard 1 "known-bad manifest requested by digest is blocked" --image "$REPO@$BAD_MANIFEST"
if [ -f "$FAKE/calls.log" ]; then bad "known-bad digest decided before any docker call"; else pass "known-bad digest decided before any docker call"; fi
guard 1 "tag resolving to the known-bad config ID is blocked" --image "$REPO:bad-config-alias"
guard 1 "tag whose repo digest is the known-bad manifest is blocked" --image "$REPO:bad-manifest-alias"
guard 1 "digest ref whose local image lacks that digest is blocked" --image "$REPO@$(dig mismatch)"

# --- platform ----------------------------------------------------------------
guard 1 "image platform different from daemon platform is blocked" --image "$REPO:arm"
FAKE_DAEMON_PLATFORM=linux/arm64 guard 0 "matching arm64 daemon accepts arm64 image" --image "$REPO:arm"
unset FAKE_DAEMON_PLATFORM
guard 1 "explicit --expected-platform mismatch is blocked" --image "$REPO:good-tag" --expected-platform linux/arm64

# --- missing / unreadable evidence --------------------------------------------
guard 1 "image absent locally fails closed (never pulls)" --image "$REPO:not-pulled"
if grep -q '^pull' "$FAKE/calls.log"; then bad "guard never pulls"; else pass "guard never pulls"; fi
guard 2 "no image and no config is a usage error"
echo 'not json' >"$TMP/broken.json"
guard 1 "unreadable compose config fails closed" --compose-config-json "$TMP/broken.json"
guard 1 "missing env file fails closed" --image "$REPO:good-tag" --env-file "$TMP/nope.env"

# --- baked configuration ------------------------------------------------------
for kind in synthetic synthetic-suffixed sentinel example-replace-me example-your-key replace-me-prefixed empty missing-key no-env no-js conflicting raw-synthetic raw-replace-me no-html; do
  guard 1 "bundle '$kind' is blocked" --image "$REPO:$kind"
done
# Every map-key value the example env files carry is a placeholder to the classifier (U17
# CL-F05R). The values come from the files themselves and are never printed.
examples="$(python3 - "$ROOT" <<'PY'
import re, sys
from pathlib import Path
root = Path(sys.argv[1])
for name in ("docker/.env.invite-production.example", "docker/.env.hosted-beta.example", "frontend/apps/web/.env.example"):
    for line in (root / name).read_text().splitlines():
        m = re.match(r"""^\s*#?\s*VITE_MAPTILER_KEY=["']?([^"'\s]*)["']?\s*$""", line)
        if m and m.group(1):
            print(f"{name}\t{m.group(1)}")
PY
)"
if [ "$(printf '%s\n' "$examples" | grep -c .)" -ge 3 ]; then pass "example env files carry at least three map-key placeholders"; else bad "example env files carry at least three map-key placeholders"; fi
while IFS=$'\t' read -r file value; do
  [ -n "$value" ] || continue
  if PYTHONPATH="$ROOT/scripts/lib" python3 -B -c 'import sys, web_bundle_map_config as m; sys.exit(0 if m.is_synthetic(sys.argv[1]) else 1)' "$value"; then
    pass "example value from $file is classified as a placeholder"
  else
    bad "example value from $file is classified as a placeholder"
  fi
done <<<"$examples"
guard 0 "valid non-synthetic image by digest passes" --image "$REPO@$GOOD_DIG" --evidence-out "$TMP/evidence.json"
assert_no_key_leak "digest pass"
if grep -q "fingerprint=$(printf '%s' "$GOOD_KEY" | sha256sum | cut -c1-12)" "$TMP/out"; then pass "pass line carries the key fingerprint"; else bad "pass line carries the key fingerprint"; fi
if python3 -c 'import json,sys; e=json.load(open(sys.argv[1])); sys.exit(0 if e.get("configId")==sys.argv[2] and e.get("configDigest")==sys.argv[2] and e.get("configDigestStatus")=="established" and e.get("daemonImageId")==sys.argv[2] and e["result"]=="PASS" and sys.argv[3] not in open(sys.argv[1]).read() else 1)' "$TMP/evidence.json" "$GOOD_ID" "$GOOD_KEY"; then
  pass "evidence JSON records established config digest and omits the key"
else
  bad "evidence JSON records established config digest and omits the key"
fi
GOOD_FP="$(printf '%s' "$GOOD_KEY" | sha256sum | cut -c1-12)"
guard 0 "expected fingerprint of the authorized key passes" --image "$REPO@$GOOD_DIG" --expected-map-key-fingerprint "$GOOD_FP"
grep -q 'fingerprintCheck=matched' "$TMP/out" && pass "pass line states the fingerprint was matched" || bad "pass line states the fingerprint was matched"
guard 1 "non-synthetic key with a different fingerprint is blocked" --image "$REPO@$GOOD_DIG" --expected-map-key-fingerprint 000000000000
PARKIO_WEB_EXPECTED_MAP_KEY_FINGERPRINT=000000000000 guard 1 "fingerprint from the environment is enforced" --image "$REPO@$GOOD_DIG"
guard 2 "malformed expected fingerprint is a usage error" --image "$REPO@$GOOD_DIG" --expected-map-key-fingerprint XYZ
guard 0 "mutable tag passes only via its resolved config ID" --image "$REPO:good-tag"
grep -q "configId=$GOOD_ID" "$TMP/out" && pass "tag pass reports the resolved config ID" || bad "tag pass reports the resolved config ID"
guard 0 "locally built image without repo digests passes" --image "local/parkio-web:sha-abc123"
if grep -q "^create .*$GOOD_ID" "$FAKE/calls.log"; then pass "bundle is read from the resolved config ID, not the tag"; else bad "bundle is read from the resolved config ID, not the tag"; fi

# --- identity stores: classic config ID vs containerd manifest ID --------------
CTRD_DIG="$(dig containerd-style)"
CTRD_CFG="$(dig containerd-style-config)"
fake_image "$REPO@$CTRD_DIG" "$CTRD_DIG" linux/amd64 "$REPO@$CTRD_DIG" good "$CTRD_CFG"
fake_reset
guard 0 "containerd-style Id equal to repo digest passes after local config establishment" --image "$REPO@$CTRD_DIG" \
  --evidence-out "$TMP/ctrd.json" --bind-override-out "$TMP/ctrd.yml"
if grep -q "configId=$CTRD_DIG" "$TMP/out"; then
  bad "containerd-style pass does not call the manifest digest configId"
else
  pass "containerd-style pass does not call the manifest digest configId"
fi
grep -q "configId=$CTRD_CFG" "$TMP/out" && pass "containerd-style pass reports the extracted config digest" \
  || bad "containerd-style pass reports the extracted config digest"
if python3 -c 'import json,sys; e=json.load(open(sys.argv[1])); sys.exit(0 if e.get("configDigestStatus")=="established" and e.get("configDigest")==sys.argv[3] and e.get("configId")==sys.argv[3] and e.get("daemonImageId")==sys.argv[2] and e.get("descriptorDigest")==sys.argv[2] and e.get("boundImage")==sys.argv[4] and e.get("result")=="PASS" else 1)' \
  "$TMP/ctrd.json" "$CTRD_DIG" "$CTRD_CFG" "$REPO@$CTRD_DIG"; then
  pass "containerd-style evidence separates manifest ID from established config digest and binds the requested digest"
else
  bad "containerd-style evidence separates manifest ID from established config digest and binds the requested digest"
fi
if python3 -c 'import json,sys; b=json.load(open(sys.argv[1])); sys.exit(0 if b.get("services",{}).get("web",{}).get("image")==sys.argv[2] and b["services"]["web"].get("pull_policy")=="never" else 1)' \
  "$TMP/ctrd.yml" "$REPO@$CTRD_DIG"; then
  pass "containerd-style override still binds the requested digest with pull_policy never"
else
  bad "containerd-style override still binds the requested digest with pull_policy never"
fi
if grep -q "^create .*$CTRD_DIG" "$FAKE/calls.log"; then
  pass "containerd-style bundle is copied from the daemon image ID"
else
  bad "containerd-style bundle is copied from the daemon image ID"
fi
NEW_MANIFEST="$(dig bad-config-new-manifest)"
fake_image "$REPO@$NEW_MANIFEST" "$NEW_MANIFEST" linux/amd64 "$REPO@$NEW_MANIFEST" good "$BAD_CONFIG"
guard 1 "a different manifest that contains the known-bad configuration is blocked" --image "$REPO@$NEW_MANIFEST"
touch "$FAKE/save-fail"
guard 1 "unavailable local config identity fails closed" --image "$REPO@$CTRD_DIG"
rm -f "$FAKE/save-fail"
touch "$FAKE/save-nocfg"
guard 1 "malformed saved manifest without a config digest fails closed" --image "$REPO@$CTRD_DIG"
rm -f "$FAKE/save-nocfg"
touch "$FAKE/save-mismatch"
guard 1 "saved metadata that is not the inspected image fails closed" --image "$REPO@$CTRD_DIG"
rm -f "$FAKE/save-mismatch"

# --- host env signal: accepted parser forms ---------------------------------
i=0
while IFS= read -r line; do
  i=$((i + 1))
  printf '%b' "$line" >"$TMP/env-$i.env"
  guard 1 "host env form #$i ($(printf '%s' "$line" | head -c 50)) is blocked" --image "$REPO@$GOOD_DIG" --env-file "$TMP/env-$i.env"
done <<'EOF'
VITE_MAPTILER_KEY=ci-web-build-security-synthetic\n
VITE_MAPTILER_KEY="ci-web-build-security-synthetic"\n
VITE_MAPTILER_KEY='ci-web-build-security-synthetic'\n
export VITE_MAPTILER_KEY=ci-web-build-security-synthetic\n
VITE_MAPTILER_KEY = ci-web-build-security-synthetic  \n
VITE_MAPTILER_KEY=ci-web-build-security-synthetic\r\n
  VITE_MAPTILER_KEY=ci-web-build-security-synthetic-suffix\n
VITE_MAPTILER_KEY=real-looking\nVITE_MAPTILER_KEY=SECRET_SENTINEL_MAPTILER_PUBLIC_KEY\n
EOF
printf 'VITE_MAPTILER_KEY=%s\r\n' "$GOOD_KEY" >"$TMP/env-good.env"
guard 0 "non-synthetic host env with a valid image passes" --image "$REPO@$GOOD_DIG" --env-file "$TMP/env-good.env"
printf 'VITE_MAPTILER_KEY=%s\n' "$GOOD_KEY" >"$TMP/env-good2.env"
guard 1 "non-synthetic host env does NOT rescue a synthetic image" --image "$REPO:synthetic" --env-file "$TMP/env-good2.env"

# --- legacy pin-file signal -----------------------------------------------------
guard 0 "repo web pin file is accepted as a secondary signal" --image "$REPO@$GOOD_DIG" --pin-file "$ROOT/docker/docker-compose.web-release-pin.yml"
printf 'services:\n  web:\n    image: %s@%s\n' "$REPO" "$BAD_MANIFEST" >"$TMP/pin-bad.yml"
guard 1 "pin file naming the known-bad digest is blocked" --image "$REPO@$GOOD_DIG" --pin-file "$TMP/pin-bad.yml"

# ---------------------------------------------------------------------------
# Executable mode / fresh checkout
# ---------------------------------------------------------------------------
echo "--- executable mode and fresh checkout ---"
cp "$GUARD" "$TMP/guard-noexec.sh"
chmod 0644 "$TMP/guard-noexec.sh"
set +e
"$TMP/guard-noexec.sh" --help >/dev/null 2>&1; rc_path=$?
bash "$TMP/guard-noexec.sh" --help >/dev/null 2>&1; rc_bash=$?
set -e
if [ "$rc_path" -eq 126 ] && [ "$rc_bash" -eq 0 ]; then
  pass "negative control: non-executable guard fails by path (126) but runs via bash"
else
  bad "negative control: expected path=126 bash=0, got path=$rc_path bash=$rc_bash"
fi

if git -C "$ROOT" rev-parse --git-dir >/dev/null 2>&1; then
  for f in scripts/guard-web-synthetic-map-deploy.sh scripts/parkio-prod-compose.sh \
           scripts/deploy-hosted-beta.sh scripts/deploy-invite-production.sh \
           scripts/rollback-hosted-beta.sh scripts/rollback-invite-production.sh; do
    mode="$(git -C "$ROOT" ls-files -s -- "$f" | awk '{print $1}')"
    if [ "$mode" = "100755" ]; then pass "index mode 100755: $f"; else bad "index mode 100755: $f (got '${mode:-untracked}')"; fi
  done
  FRESH="$TMP/fresh"
  mkdir -p "$FRESH"
  (cd "$ROOT" && git checkout-index -a -f --prefix="$FRESH/" 2>/dev/null) || true
  if [ -f "$FRESH/scripts/parkio-prod-compose.sh" ]; then
    fake_reset
    compose_model "$REPO@$GOOD_DIG"
    printf 'VITE_MAPTILER_KEY=%s\n' "$GOOD_KEY" >"$TMP/fresh.env"
    set +e
    PATH="$FAKE/bin:$REAL_PATH" PARKIO_ENV_FILE="$TMP/fresh.env" \
      "$FRESH/scripts/parkio-prod-compose.sh" up -d --no-build --no-deps web >"$TMP/out" 2>"$TMP/err"
    rc=$?
    set -e
    if [ "$rc" -eq 0 ] && grep -q 'web-map-deploy-guard: PASS' "$TMP/out" && grep -q 'MUTATION .* up -d --no-build --no-deps web' "$FAKE/mutations.log"; then
      pass "fresh checkout: wrapper runs by path and executes the guard"
    else
      bad "fresh checkout: wrapper runs by path and executes the guard (rc=$rc)"
    fi
  else
    bad "fresh checkout export failed"
  fi
fi

# ---------------------------------------------------------------------------
# Real caller: scripts/parkio-prod-compose.sh
# ---------------------------------------------------------------------------
echo "--- scripts/parkio-prod-compose.sh ---"
printf 'VITE_MAPTILER_KEY=%s\n' "$GOOD_KEY" >"$TMP/prod.env"

wrapper() { # wrapper EXPECTED_RC EXPECT_MUTATION(yes|no) NAME ARGS...
  local expected="$1" want="$2" name="$3" rc mutated=no
  shift 3
  set +e
  PATH="$FAKE/bin:$REAL_PATH" PARKIO_ENV_FILE="${WRAPPER_ENV:-$TMP/prod.env}" \
    bash "$ROOT/scripts/parkio-prod-compose.sh" "$@" >"$TMP/out" 2>"$TMP/err"
  rc=$?
  set -e
  [ -s "$FAKE/mutations.log" ] && mutated=yes
  if [ "$rc" -eq "$expected" ] && [ "$mutated" = "$want" ]; then
    pass "$name (exit $rc, mutation=$mutated)"
  else
    bad "$name: expected exit $expected mutation=$want, got exit $rc mutation=$mutated"
  fi
}

fake_reset; compose_model "$REPO:synthetic"
wrapper 0 yes "gateway-only --no-deps up is not gated (no web)" up -d --no-build --no-deps gateway-service
# N-17: mutating gateway-only paths now render compose config for image provenance.
# That is not a web inspection. Still require that the web image itself is never inspected.
if grep -E '^image inspect .*web' "$FAKE/calls.log" >/dev/null 2>&1; then
  bad "gateway-only op never inspects web"
else
  pass "gateway-only op never inspects web"
fi
fake_reset; compose_model "$REPO:synthetic"
wrapper 0 yes "non-creating subcommand (ps) is not gated" ps
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "synthetic web image: 'up -d --no-deps web' blocked before compose up" up -d --no-build --no-deps web
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "synthetic web image: 'up -d' (all services) blocked" up -d --no-build
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "synthetic web image: 'up -d gateway-service' without --no-deps blocked" up -d gateway-service
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "synthetic web image: value option not mistaken for a service (--timeout 30)" up -d --no-deps --timeout 30
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "synthetic web image: global --profile before up is still gated" --profile ops up -d
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "synthetic web image: 'create web' blocked" create web
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "synthetic web image: 'run --rm web sh' blocked" run --rm web sh
fake_reset; compose_model "$REPO@$GOOD_DIG"
wrapper 1 no "'up --build' refused when web is targeted" up -d --build web
fake_reset; compose_model "$REPO@$GOOD_DIG"
wrapper 1 no "'up --pull always' refused when web is targeted" up -d --pull always
fake_reset; compose_model "$REPO@$GOOD_DIG"
wrapper 1 no "'up --pull=always' refused when web is targeted" up -d --pull=always web
fake_reset; compose_model "$REPO@$GOOD_DIG"
wrapper 0 yes "valid web image: 'up -d --no-deps --force-recreate web' passes" up -d --no-build --no-deps --force-recreate web
fake_reset; compose_model "$REPO@$GOOD_DIG"
cat >"$TMP/extra.yml" <<'EOF'
services: {}
EOF
wrapper 0 yes "operator -f overlay is included in the model the guard reads" -f "$TMP/extra.yml" up -d --no-deps web
grep -q -- "-f $TMP/extra.yml config --format json" "$FAKE/config.log" && pass "guard rendered config with the operator overlay" || bad "guard rendered config with the operator overlay"
fake_reset; compose_model "-"
wrapper 0 yes "model without a web service skips the guard" up -d
fake_reset; compose_model "$REPO@$GOOD_DIG"; touch "$FAKE/compose-fail"
wrapper 1 no "compose config render failure fails closed" up -d --no-deps web
fake_reset; compose_model "$REPO:not-pulled"
wrapper 1 no "web image not pulled yet: blocked, nothing started" up -d --no-deps web
fake_reset; compose_model "$REPO@$GOOD_DIG"
printf 'export VITE_MAPTILER_KEY="ci-web-build-security-synthetic"\r\n' >"$TMP/prod-bad.env"
WRAPPER_ENV="$TMP/prod-bad.env" wrapper 1 no "synthetic host env blocks even a valid image" up -d --no-deps web
fake_reset; compose_model "$REPO:synthetic"
PARKIO_SKIP_WEB_MAP_GUARD=1 wrapper 1 no "legacy PARKIO_SKIP_WEB_MAP_GUARD=1 no longer skips" up -d --no-deps web
fake_reset; compose_model "$REPO:synthetic"
PARKIO_SKIP_WEB_MAP_GUARD=I_ACCEPT_UNVERIFIED_WEB_IMAGE wrapper 0 yes "explicit break-glass token skips with a warning" up -d --no-deps web
grep -q 'break-glass' "$TMP/err" && pass "break-glass warning printed" || bad "break-glass warning printed"

echo "--- conf.d check (B8b, real wrapper) ---"
fake_reset; compose_model_conf_d "$REPO@$GOOD_DIG"
wrapper 1 no "tmpfs at /etc/nginx/conf.d with an image built before #198: refused, nothing started" up -d --no-deps web
grep -q 'built before #198' "$TMP/err" && grep -q 'move the web pin' "$TMP/err" && pass "refusal names the cause and the fix" || bad "refusal names the cause and the fix"
grep -q '^create .*--entrypoint /parkio-web-conf-d-guard-noop' "$FAKE/calls.log" && ! grep -Eq '^(start|run|exec) ' "$FAKE/calls.log" && pass "conf.d check creates the image and never starts it" || bad "conf.d check creates the image and never starts it"
fake_reset; compose_model_conf_d "$REPO@$B9_DIG"
wrapper 0 yes "tmpfs at /etc/nginx/conf.d with an image from #198 on: started" up -d --no-deps web
grep -q 'web-conf-d-guard: PASS' "$TMP/out" && pass "conf.d check passed before the start" || bad "conf.d check passed before the start"
grep -q 'SECRET\|listen 80' "$TMP/out" "$TMP/err" && bad "template content printed" || pass "template content not printed"
fake_reset; compose_model "$REPO@$GOOD_DIG"
wrapper 0 yes "no tmpfs at /etc/nginx/conf.d: conf.d check skipped" up -d --no-deps web
grep -q 'web-conf-d-guard: SKIP' "$TMP/out" && ! grep -q 'parkio-web-conf-d-guard-noop' "$FAKE/calls.log" && pass "skip inspects nothing" || bad "skip inspects nothing"
fake_reset; compose_model_conf_d "$REPO@$B9_DIG"; touch "$FAKE/cp-template-error"
wrapper 1 no "conf.d inspection failure: refused, nothing started" up -d --no-deps web
grep -q 'cannot inspect' "$TMP/err" && pass "inspection failure is named" || bad "inspection failure is named"

echo "--- separate break-glass flags (F4, real wrapper) ---"
MAP_TOKEN=I_ACCEPT_UNVERIFIED_WEB_IMAGE
CONF_D_TOKEN=I_ACCEPT_UNCHECKED_WEB_CONF_D
fake_reset; compose_model_conf_d "$REPO@$GOOD_DIG"
PARKIO_SKIP_WEB_MAP_GUARD=$MAP_TOKEN wrapper 1 no "map break-glass keeps the conf.d check: an image built before #198 is refused" up -d --no-deps web
grep -q 'built before #198' "$TMP/err" && pass "the conf.d check named the model's image" || bad "the conf.d check named the model's image"
fake_reset; compose_model_conf_d "$REPO:synthetic-b9"
PARKIO_SKIP_WEB_MAP_GUARD=$MAP_TOKEN wrapper 0 yes "map break-glass alone: a synthetic image with a rendered conf.d starts" up -d --no-deps web
grep -q 'web-conf-d-guard: PASS' "$TMP/out" && grep -q 'PARKIO_SKIP_WEB_MAP_GUARD break-glass' "$TMP/err" && pass "conf.d passed under the map break-glass, with its warning" || bad "conf.d passed under the map break-glass, with its warning"
fake_reset; compose_model_conf_d "$REPO:synthetic-b9"
PARKIO_SKIP_WEB_CONF_D_CHECK=$CONF_D_TOKEN wrapper 1 no "conf.d break-glass keeps the map guard: a synthetic image is refused" up -d --no-deps web
fake_reset; compose_model_conf_d "$REPO@$GOOD_DIG"
PARKIO_SKIP_WEB_CONF_D_CHECK=$CONF_D_TOKEN wrapper 0 yes "conf.d break-glass alone: a verified image built before #198 starts, bound" up -d --no-deps web
grep -q 'PARKIO_SKIP_WEB_CONF_D_CHECK break-glass' "$TMP/err" && grep -Eq '^MUTATION .* -f [^ ]*web-binding\.yml up -d --no-deps web$' "$FAKE/mutations.log" && pass "conf.d break-glass warned and the map guard still bound web" || bad "conf.d break-glass warned and the map guard still bound web"
# #280 review N1: an image from #198 on would pass both checks, so only the flag value can refuse it.
for value in 1 0 false yes "$MAP_TOKEN"; do
  fake_reset; compose_model_conf_d "$REPO@$B9_DIG"
  PARKIO_SKIP_WEB_CONF_D_CHECK=$value wrapper 1 no "conf.d break-glass value '$value' is refused before anything starts" up -d --no-deps web
done
fake_reset; compose_model_conf_d "$REPO:synthetic"
PARKIO_SKIP_WEB_MAP_GUARD=$MAP_TOKEN PARKIO_SKIP_WEB_CONF_D_CHECK=$CONF_D_TOKEN wrapper 0 yes "both break-glasses set: both checks skipped, with both warnings" up -d --no-deps web
grep -q 'PARKIO_SKIP_WEB_MAP_GUARD break-glass' "$TMP/err" && grep -q 'PARKIO_SKIP_WEB_CONF_D_CHECK break-glass' "$TMP/err" && pass "both warnings printed" || bad "both warnings printed"

echo "--- compose argument parsing (real wrapper) ---"
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "run --no-deps --use-aliases web <cmd>: --use-aliases is a flag, web is gated" run --no-deps --use-aliases web echo hi
fake_reset; compose_model "$REPO:synthetic"
wrapper 0 yes "run --no-deps --use-aliases gateway-service web: command arg 'web' is not a service" run --no-deps --use-aliases gateway-service web
fake_reset; compose_model "$REPO:synthetic"
wrapper 0 yes "run --no-deps gateway-service --no-deps --pull=always web: command args resembling options are ignored" run --no-deps gateway-service --no-deps --pull=always web
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "run --rm -T --no-deps -e K=V web sh: value option then web is gated" run --rm -T --no-deps -e K=V web sh
fake_reset; compose_model "$REPO:synthetic"
wrapper 0 yes "up --pull=missing --no-deps gateway-service (option=value form) is not gated" up -d --pull=missing --no-deps gateway-service
fake_reset; compose_model "$REPO:synthetic"
wrapper 0 yes "up --no-deps gateway-service --timeout=30 (trailing option=value) is not gated" up --no-deps -d gateway-service --timeout=30
fake_reset; compose_model "$REPO:synthetic"
wrapper 0 yes "-p parkio up -d --no-deps gateway-service (global value option) is not gated" -p parkio up -d --no-deps gateway-service
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "up --no-deps=false gateway-service keeps dependencies and is gated" up -d --no-deps=false gateway-service
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "up --no-deps --scale web=2 gateway-service is gated" up -d --no-deps --scale web=2 gateway-service
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "unrecognised up option is ambiguous and gated" up -d --made-up-flag --no-deps gateway-service
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "combined short flags (-dV) are ambiguous and gated" up -dV --no-deps gateway-service
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "unrecognised global option before up is ambiguous and gated" --made-up-global value up -d --no-deps gateway-service
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "--profile=ops (global option=value) up -d is gated" --profile=ops up -d
fake_reset; compose_model "$REPO:synthetic"
wrapper 0 yes "up --no-deps -- gateway-service is not gated" up -d --no-deps -- gateway-service
fake_reset; compose_model "$REPO:synthetic"
wrapper 1 no "up --no-deps -- web is gated" up -d --no-deps -- web
fake_reset; compose_model "$REPO@$GOOD_DIG"
wrapper 1 no "up --build=true web is refused" up -d --build=true web
fake_reset; compose_model "$REPO@$GOOD_DIG"
wrapper 1 no "run --build web is refused" run --build web true

echo "--- binding override passed to Compose (real wrapper) ---"
fake_reset; compose_model "$REPO@$GOOD_DIG"
wrapper 0 yes "digest-pinned web: compose runs with the binding override" up -d --no-build --no-deps web
if grep -q "^BINDING .*\"image\": \"$REPO@$GOOD_DIG\".*\"pull_policy\": \"never\"" "$FAKE/mutations.log"; then
  pass "digest-pinned web is bound to the verified manifest ref with pull_policy never"
else
  bad "digest-pinned web is bound to the verified manifest ref with pull_policy never"
fi
if grep -Eq '^MUTATION .* -f [^ ]*web-binding\.yml up -d --no-build --no-deps web$' "$FAKE/mutations.log"; then
  pass "binding override is the last -f, after the operator's arguments' globals"
else
  bad "binding override is the last -f, after the operator's arguments' globals"
fi
fake_reset; compose_model "$REPO:good-tag"
wrapper 0 yes "tag-selected web: compose runs with the binding override" -f "$TMP/extra.yml" up -d --no-deps web
if grep -q "^BINDING .*\"image\": \"$GOOD_ID\"" "$FAKE/mutations.log" && grep -Eq -- "-f $TMP/extra.yml -f [^ ]*web-binding\.yml up" "$FAKE/mutations.log"; then
  pass "tag-selected web is bound to the verified config ID, override after operator -f"
else
  bad "tag-selected web is bound to the verified config ID, override after operator -f"
fi
fake_reset; compose_model "$REPO:synthetic"
wrapper 0 yes "gateway-only op gets no binding override" up -d --no-build --no-deps gateway-service
grep -q 'web-binding' "$FAKE/mutations.log" && bad "gateway-only op gets no binding override (file)" || pass "gateway-only op gets no binding override (file)"
if ls "${TMPDIR:-/tmp}"/tmp.* 2>/dev/null | xargs -r grep -l 'pull_policy' 2>/dev/null | grep -q .; then
  bad "no binding/model temp files left behind"
else
  pass "no binding/model temp files left behind"
fi

# ---------------------------------------------------------------------------
# Real caller: parkio_compose_up (deploy-hosted-beta, deploy-invite-production, rollback)
# ---------------------------------------------------------------------------
echo "--- parkio_compose_up (scripts/lib/deploy-common.sh) ---"
compose_up() { # compose_up EXPECTED_RC EXPECT_MUTATION NAME [RUNTIME_SERVICES...]
  local expected="$1" want="$2" name="$3" rc mutated=no
  shift 3
  set +e
  PATH="$FAKE/bin:$REAL_PATH" bash -c '
    set -euo pipefail
    source "$1/scripts/lib/deploy-common.sh"
    PARKIO_COMPOSE_FILES="-f docker/docker-compose.yml"
    env_file="$2"; shift 2
    PARKIO_RUNTIME_SERVICES=("$@")
    parkio_compose_up "$env_file"
    echo AFTER_UP
  ' _ "$ROOT" "$TMP/prod.env" "$@" >"$TMP/out" 2>"$TMP/err"
  rc=$?
  set -e
  [ -s "$FAKE/mutations.log" ] && mutated=yes
  if [ "$rc" -eq "$expected" ] && [ "$mutated" = "$want" ]; then
    pass "$name (exit $rc, mutation=$mutated)"
  else
    bad "$name: expected exit $expected mutation=$want, got exit $rc mutation=$mutated"
  fi
}
fake_reset; compose_model "$REPO:synthetic"
compose_up 1 no "deploy/rollback up with synthetic web image aborts before compose up" gateway-service web caddy
grep -q AFTER_UP "$TMP/out" && bad "set -e caller stops after guard failure" || pass "set -e caller stops after guard failure"
fake_reset; compose_model "local/parkio-web:sha-abc123"
compose_up 0 yes "deploy/rollback up with locally built valid web image proceeds" gateway-service web caddy
if grep -q "^BINDING .*\"image\": \"$(cfg_id 30)\".*\"pull_policy\": \"never\"" "$FAKE/mutations.log" && grep -Eq '^MUTATION .* -f [^ ]*web-binding\.yml up -d gateway-service web caddy$' "$FAKE/mutations.log"; then
  pass "parkio_compose_up binds web to the verified config ID as the last -f"
else
  bad "parkio_compose_up binds web to the verified config ID as the last -f"
fi
fake_reset; compose_model "-"
compose_up 0 yes "deploy/rollback up with no web service in the model proceeds" gateway-service
fake_reset; compose_model "$REPO@$BAD_MANIFEST"
compose_up 1 no "rollback to the known-bad manifest is refused"
fake_reset; compose_model_conf_d "$REPO@$GOOD_DIG"
compose_up 1 no "deploy/rollback with the conf.d tmpfs and an image built before #198 is refused" gateway-service web
fake_reset; compose_model_conf_d "$REPO@$B9_DIG"
compose_up 0 yes "deploy/rollback with the conf.d tmpfs and an image from #198 on proceeds" gateway-service web
fake_reset; compose_model_conf_d "$REPO@$GOOD_DIG"
PARKIO_SKIP_WEB_MAP_GUARD=I_ACCEPT_UNVERIFIED_WEB_IMAGE compose_up 1 no "deploy/rollback: map break-glass keeps the conf.d check" gateway-service web
fake_reset; compose_model_conf_d "$REPO:synthetic-b9"
PARKIO_SKIP_WEB_CONF_D_CHECK=I_ACCEPT_UNCHECKED_WEB_CONF_D compose_up 1 no "deploy/rollback: conf.d break-glass keeps the map guard" gateway-service web
fake_reset; compose_model_conf_d "$REPO@$GOOD_DIG"
PARKIO_SKIP_WEB_CONF_D_CHECK=I_ACCEPT_UNCHECKED_WEB_CONF_D compose_up 0 yes "deploy/rollback: conf.d break-glass alone proceeds with the bound image" gateway-service web
for value in 1 0 false yes I_ACCEPT_UNVERIFIED_WEB_IMAGE; do
  fake_reset; compose_model_conf_d "$REPO@$B9_DIG"
  PARKIO_SKIP_WEB_CONF_D_CHECK=$value compose_up 1 no "deploy/rollback: conf.d break-glass value '$value' is refused" gateway-service web
done
fake_reset; compose_model_conf_d "$REPO@$B9_DIG"
PARKIO_SKIP_WEB_MAP_GUARD=I_ACCEPT_UNVERIFIED_WEB_IMAGE compose_up 0 yes "deploy/rollback: map break-glass alone with an image from #198 on proceeds" gateway-service web
grep -q 'web-conf-d-guard: PASS' "$TMP/out" && pass "deploy/rollback: the conf.d check passed under the map break-glass" || bad "deploy/rollback: the conf.d check passed under the map break-glass"

for f in scripts/deploy-hosted-beta.sh scripts/deploy-invite-production.sh scripts/rollback-hosted-beta.sh; do
  if grep -Eq '^[^#]*(docker compose|parkio_compose)[^#]*[[:space:]]up([[:space:]]|$)' "$ROOT/$f"; then
    bad "$f starts containers only through parkio_compose_up"
  else
    pass "$f starts containers only through parkio_compose_up"
  fi
done

# ---------------------------------------------------------------------------
# Part B: real docker daemon with tiny fixture images
# ---------------------------------------------------------------------------
# ---------------------------------------------------------------------------
# H2 (owner decision 2026-10-05): the web image must call the API the env intends
# ---------------------------------------------------------------------------
echo "--- web API endpoint check (scripts/lib/web_api_endpoint_guard.py) ---"
fake_image "$REPO:beta-api" "$(cfg_id 90)" linux/amd64 "" good-beta-api
fake_image "$REPO:web-host-api" "$(cfg_id 91)" linux/amd64 "" good-web-host
# compose_model_api IMAGE [INTENDED_URL|-] [DOMAIN] [WEB_DOMAIN]: web with that VITE_API_BASE_URL build
# argument (- = none), plus Caddy with PARKIO_DOMAIN and PARKIO_WEB_DOMAIN when they are given.
compose_model_api() {
  python3 - "$FAKE/compose-config.json" "$1" "${2:-$PROD_API}" "${3:-}" "${4:-}" <<'PY'
import json, sys
out, image, intended, domain, web_domain = sys.argv[1:6]
web = {"image": image}
if intended != "-":
    web["build"] = {"args": {"VITE_API_BASE_URL": intended}}
services = {"gateway-service": {"image": "gw:1"}, "web": web}
if domain:
    environment = {"PARKIO_DOMAIN": domain}
    if web_domain:
        environment["PARKIO_WEB_DOMAIN"] = web_domain
    services["caddy"] = {"image": "caddy:2", "environment": environment}
json.dump({"services": services}, open(out, "w"))
PY
}
api_reason() { # api_reason NAME FIXED_TEXT
  if grep -qF -- "$2" "$TMP/err"; then pass "$1: names the reason"; else bad "$1: '$2' not in the error output"; fi
}
SKIP_MAP=I_ACCEPT_UNVERIFIED_WEB_IMAGE
SKIP_CONF_D=I_ACCEPT_UNCHECKED_WEB_CONF_D

# The Civo production wrapper: every call that can start web is checked.
fake_reset; compose_model_api "$REPO:good-tag" "$BETA_API" api.beta.example.com
wrapper 1 no "wrapper: production web image with a beta env is refused before compose up" up -d --no-build --no-deps web
api_reason "wrapper: production image, beta env" "built to call $PROD_API, but this deploy's env intends $BETA_API"
fake_reset; compose_model_api "$REPO:beta-api" "$PROD_API" api.parkio.dev
wrapper 1 no "wrapper: beta web image with the production env is refused before compose up" up -d --no-build --no-deps web
api_reason "wrapper: beta image, production env" "built to call $BETA_API, but this deploy's env intends $PROD_API"
fake_reset; compose_model_api "$REPO:good-tag" "$PROD_API" api.parkio.dev
wrapper 0 yes "wrapper: a web image built for the env's API starts" up -d --no-build --no-deps web
if grep -qF "web-api-endpoint-guard: PASS" "$TMP/out"; then pass "wrapper: the match is reported"; else bad "wrapper: the match is reported"; fi
fake_reset; compose_model_api "$REPO:good-tag" "HTTPS://API.parkio.dev:443/api/v1/" API.PARKIO.DEV
wrapper 0 yes "wrapper: scheme and host case, the default port and a trailing slash do not matter" up -d --no-build --no-deps web
fake_reset; compose_model_api "$REPO:good-tag" -
wrapper 1 no "wrapper: a model without VITE_API_BASE_URL (env omitted) is refused" up -d --no-build --no-deps web
api_reason "wrapper: env omitted" "sets no VITE_API_BASE_URL"
fake_reset; compose_model_api "$REPO:good-tag" "$PROD_API" api.beta.example.com
wrapper 1 no "wrapper: VITE_API_BASE_URL on another host than PARKIO_DOMAIN is refused" up -d --no-build --no-deps web
api_reason "wrapper: endpoint off PARKIO_DOMAIN" "does not point at its PARKIO_DOMAIN"
# D-F4: the web app moves to the API on the web host. The present image and the new one start with the
# env file as it is and with one that names the web host, so the scripts can be deployed first and a
# rollback needs no env change. The other environment stays refused.
for env_api in "$PROD_API" "$PROD_WEB_API"; do
  for own_image in good-tag web-host-api; do
    fake_reset; compose_model_api "$REPO:$own_image" "$env_api" api.parkio.dev app.parkio.dev
    wrapper 0 yes "wrapper: $own_image starts with VITE_API_BASE_URL=$env_api" up -d --no-build --no-deps web
  done
  fake_reset; compose_model_api "$REPO:beta-api" "$env_api" api.parkio.dev app.parkio.dev
  wrapper 1 no "wrapper: a beta image is refused with VITE_API_BASE_URL=$env_api" up -d --no-build --no-deps web
  api_reason "wrapper: beta image, two production addresses" "built to call $BETA_API, but this deploy's env intends $env_api"
done
fake_reset; compose_model_api "$REPO:web-host-api" "$BETA_API" api.beta.example.com app.beta.example.com
wrapper 1 no "wrapper: production's web-host image with a beta env is refused" up -d --no-build --no-deps web
api_reason "wrapper: production web-host image, beta env" "built to call $PROD_WEB_API, but this deploy's env intends $BETA_API"
fake_reset; compose_model_api "$REPO:web-host-api" "$PROD_API" api.parkio.dev
wrapper 1 no "wrapper: without PARKIO_WEB_DOMAIN in the model, the web-host image is refused" up -d --no-build --no-deps web
fake_reset; compose_model_api "$REPO:no-html" "$PROD_API"
PARKIO_SKIP_WEB_MAP_GUARD="$SKIP_MAP" wrapper 1 no "wrapper: an unreadable bundle is refused, also with the map guard skipped" up -d --no-build --no-deps web
api_reason "wrapper: unreadable bundle" "cannot copy /usr/share/nginx/html out of"
fake_reset; compose_model_api "$REPO:no-env" "$PROD_API"
PARKIO_SKIP_WEB_MAP_GUARD="$SKIP_MAP" wrapper 1 no "wrapper: a bundle without an inlined API base URL is refused" up -d --no-build --no-deps web
api_reason "wrapper: no inlined API base URL" "inlines no VITE_API_BASE_URL"
fake_reset; compose_model_api "$REPO:good-tag" "$BETA_API" api.beta.example.com
PARKIO_SKIP_WEB_MAP_GUARD="$SKIP_MAP" PARKIO_SKIP_WEB_CONF_D_CHECK="$SKIP_CONF_D" \
  wrapper 1 no "wrapper: with both break-glasses set, the API endpoint check still refuses" up -d --no-build --no-deps web
fake_reset; compose_model_api "$REPO:good-tag" "$BETA_API" api.beta.example.com
wrapper 0 yes "wrapper: a call that cannot start web is not checked" up -d --no-build --no-deps gateway-service

# The hosted-beta deploy and rollback start containers only through parkio_compose_up (checked
# above); for the hosted-beta profile it runs the same check.
fake_reset; compose_model_api "$REPO:good-tag" "$BETA_API" api.beta.example.com
PARKIO_DEPLOYMENT_PROFILE=hosted-beta compose_up 1 no "hosted-beta deploy/rollback: production web image with a beta env is refused" web
fake_reset; compose_model_api "$REPO:beta-api" "$PROD_API" api.parkio.dev
PARKIO_DEPLOYMENT_PROFILE=hosted-beta compose_up 1 no "hosted-beta deploy/rollback: beta web image with the production env is refused" web
fake_reset; compose_model_api "$REPO:beta-api" "$BETA_API" api.beta.example.com
PARKIO_DEPLOYMENT_PROFILE=hosted-beta compose_up 0 yes "hosted-beta deploy/rollback: a web image built for the env's API starts" web
for own_image in good-tag web-host-api; do
  fake_reset; compose_model_api "$REPO:$own_image" "$PROD_API" api.parkio.dev app.parkio.dev
  PARKIO_DEPLOYMENT_PROFILE=hosted-beta compose_up 0 yes "hosted-beta deploy/rollback: $own_image starts (either address of the environment, D-F4)" web
done
fake_reset; compose_model_api "$REPO:good-tag" -
PARKIO_DEPLOYMENT_PROFILE=hosted-beta compose_up 1 no "hosted-beta deploy/rollback: a model without VITE_API_BASE_URL is refused" web
fake_reset; compose_model_api "$REPO:no-html" "$PROD_API"
PARKIO_DEPLOYMENT_PROFILE=hosted-beta PARKIO_SKIP_WEB_MAP_GUARD="$SKIP_MAP" \
  compose_up 1 no "hosted-beta deploy/rollback: an unreadable bundle is refused, also with the map guard skipped" web
fake_reset; compose_model_api "$REPO:good-tag" "$BETA_API" api.beta.example.com
PARKIO_DEPLOYMENT_PROFILE=hosted-beta PARKIO_SKIP_WEB_MAP_GUARD="$SKIP_MAP" PARKIO_SKIP_WEB_CONF_D_CHECK="$SKIP_CONF_D" \
  compose_up 1 no "hosted-beta deploy/rollback: with both break-glasses set, the API endpoint check still refuses" web
# Outside H2's scope: other profiles keep their existing checks only.
fake_reset; compose_model_api "$REPO:good-tag" "$BETA_API" api.beta.example.com
PARKIO_DEPLOYMENT_PROFILE=invite-production compose_up 0 yes "invite-production: the API endpoint check is not applied (H2 covers hosted-beta)" web

echo "=== Part B: real docker fixtures ==="
if docker version >/dev/null 2>&1 && [ "${PARKIO_GUARD_TEST_REAL_DOCKER:-1}" != "0" ]; then
  TAG="parkio-web-map-guard-test"
  built=()
  build_fixture() { # build_fixture NAME KIND
    local ctx="$TMP/ctx-$1"
    mkdir -p "$ctx/root"
    bundle "$2" "$ctx/root"
    printf 'FROM scratch\nCOPY root/ /\n' >"$ctx/Dockerfile"
    docker build -q -t "$TAG:$1" "$ctx" >/dev/null
    built+=("$TAG:$1")
  }
  cleanup_real() { [ "${#built[@]}" -gt 0 ] && docker rmi -f "${built[@]}" >/dev/null 2>&1 || true; rm -rf "$TMP"; }
  trap cleanup_real EXIT
  build_fixture good good
  build_fixture synthetic synthetic
  build_fixture nohtml no-html
  docker tag "$TAG:synthetic" "$TAG:innocent-looking-alias"
  built+=("$TAG:innocent-looking-alias")

  real_guard() {
    local expected="$1" name="$2" rc
    shift 2
    set +e
    bash "$GUARD" "$@" >"$TMP/out" 2>"$TMP/err"
    rc=$?
    set -e
    if [ "$rc" -eq "$expected" ]; then pass "real docker: $name (exit $rc)"; else bad "real docker: $name: expected $expected, got $rc"; fi
  }
  before="$(docker ps -aq | sort)"
  real_guard 0 "valid non-synthetic image passes" --image "$TAG:good"
  assert_no_key_leak "real docker pass"
  real_guard 1 "synthetic baked key is blocked" --image "$TAG:synthetic"
  real_guard 1 "retagged synthetic image is blocked by content" --image "$TAG:innocent-looking-alias"
  real_guard 1 "image without a web root is blocked" --image "$TAG:nohtml"
  real_guard 1 "image absent locally is blocked" --image "$TAG:never-built"
  after="$(docker ps -aq | sort)"
  if [ "$before" = "$after" ]; then pass "real docker: inspection containers are removed"; else bad "real docker: inspection containers are removed"; fi
else
  if [ "${PARKIO_GUARD_TEST_REQUIRE_DOCKER:-0}" = "1" ]; then
    TESTS=$((TESTS + 1)); FAILED=$((FAILED + 1))
    echo "FAIL real docker required (PARKIO_GUARD_TEST_REQUIRE_DOCKER=1) but unavailable"
  else
    echo "SKIP Part B: docker daemon not available"
  fi
fi

# ---------------------------------------------------------------------------
# Part C: image-to-deployment binding against real Compose + real daemon.
# A docker shim substitutes an UNVERIFIED image between verification and the
# Compose mutation; each scenario has a break-glass control proving the
# substitution would otherwise have been deployed.
# ---------------------------------------------------------------------------
echo "=== Part C: binding with real docker compose ==="
if docker version >/dev/null 2>&1 && docker compose version >/dev/null 2>&1 && [ "${PARKIO_GUARD_TEST_REAL_DOCKER:-1}" != "0" ]; then
  REAL_DOCKER="$(command -v docker)"
  # The fixture images build FROM the web runtime base, read from the runtime stage of the web
  # Dockerfile, so the fixture follows each base bump (#600). Anything but exactly one pinned
  # `FROM nginx:<tag>@sha256:<digest> AS runtime` line stops the suite.
  WEB_DOCKERFILE="$ROOT/frontend/apps/web/Dockerfile"
  BASE_IMG="$(sed -n 's/^FROM \(nginx:[^[:space:]@]*@sha256:[0-9a-f]\{64\}\) AS runtime$/\1/p' "$WEB_DOCKERFILE")"
  if [ -z "$BASE_IMG" ] || [ "$(printf '%s\n' "$BASE_IMG" | wc -l)" -ne 1 ]; then
    echo "FAIL Part C: $WEB_DOCKERFILE needs exactly one 'FROM nginx:<tag>@sha256:<digest> AS runtime' line" >&2
    exit 1
  fi
  echo "Part C fixture base: $BASE_IMG (the runtime stage of frontend/apps/web/Dockerfile)"
  docker image inspect "$BASE_IMG" >/dev/null 2>&1 || docker pull -q "$BASE_IMG" >/dev/null
  C="$TMP/partc"; mkdir -p "$C/good/root" "$C/bad/root" "$C/shim"
  PROJ="pwgc$$"
  bundle good "$C/good/root"; bundle synthetic "$C/bad/root"
  for k in good bad; do printf 'FROM %s\nCOPY root/ /\n' "$BASE_IMG" >"$C/$k/Dockerfile"; done
  docker build -q -t "pwg.invalid/web:good-$PROJ" "$C/good" >/dev/null
  docker build -q -t "pwg.invalid/web:bad-$PROJ" "$C/bad" >/dev/null
  CG="$(docker image inspect -f '{{.Id}}' "pwg.invalid/web:good-$PROJ")"
  CB="$(docker image inspect -f '{{.Id}}' "pwg.invalid/web:bad-$PROJ")"
  REG_CID=""
  cleanup_c() {
    docker compose -p "$PROJ" -f "$C/base.yml" down -t 0 --remove-orphans >/dev/null 2>&1 || true
    [ -n "$REG_CID" ] && docker rm -f "$REG_CID" >/dev/null 2>&1 || true
    docker images -q --filter "reference=pwg.invalid/web" | sort -u | xargs -r docker rmi -f >/dev/null 2>&1 || true
    docker images -q --filter "reference=127.0.0.1:*/pwg/web" | sort -u | xargs -r docker rmi -f >/dev/null 2>&1 || true
    if declare -F cleanup_real >/dev/null; then cleanup_real; else rm -rf "$TMP"; fi
  }
  trap cleanup_c EXIT

  # Shim: on the first Compose mutation, run $C/action (tag move / model edit), then pass through.
  cat >"$C/shim/docker" <<SH
#!/usr/bin/env bash
if [ "\$1" = "compose" ] && [ -f "$C/action" ]; then
  mut=0; for a in "\$@"; do case "\$a" in config) mut=0; break ;; up|create|run) mut=1 ;; esac; done
  if [ "\$mut" -eq 1 ]; then bash "$C/action"; rm -f "$C/action"; fi
fi
if [ "\$1" = "compose" ]; then
  for a in "\$@"; do case "\$a" in config) break ;; up|create|run) echo "\$*" >>"$C/mutations.log"; break ;; esac; done
fi
exec "$REAL_DOCKER" "\$@"
SH
  chmod +x "$C/shim/docker"

  base_model() { # base_model IMAGE
    cat >"$C/base.yml" <<YML
name: $PROJ
services:
  web:
    image: $1
    network_mode: none
    build:
      context: $C/bad
      args:
        VITE_API_BASE_URL: $PROD_API
YML
  }
  rel_base="$(python3 -c 'import os,sys; print(os.path.relpath(sys.argv[1], sys.argv[2]))' "$C/base.yml" "$ROOT")"
  printf '%s\n' "$rel_base" >"$C/files.list"
  printf 'VITE_MAPTILER_KEY=%s\n' "$GOOD_KEY" >"$C/env"

  reset_c() {
    docker compose -p "$PROJ" -f "$C/base.yml" down -t 0 >/dev/null 2>&1 || true
    docker tag "$CG" "pwg.invalid/web:moving-$PROJ"
    base_model "pwg.invalid/web:moving-$PROJ"
    rm -f "$C/action" "$C/mutations.log"
  }
  blocked_before_compose() { # blocked_before_compose NAME GUARD_REASON_REGEX
    if [ "$CRC" -ne 0 ] && [ ! -s "$C/mutations.log" ] && [ "$(web_image)" = "none" ] && grep -Eq "$2" "$TMP/err"; then
      pass "real compose: $1"
    else
      bad "real compose: $1 (rc $CRC, compose mutation $( [ -s "$C/mutations.log" ] && echo ran || echo none))"
    fi
  }
  web_image() {
    if [ -z "$("$REAL_DOCKER" ps -aq --filter "name=^/${PROJ}-web-1\$")" ]; then echo none; return; fi
    "$REAL_DOCKER" inspect -f '{{.Image}}' "$PROJ-web-1"
  }
  wrap_c() { # wrap_C ARGS... (env: extra vars already exported by caller)
    set +e
    PATH="$C/shim:$REAL_PATH" PARKIO_ENV_FILE="$C/env" PARKIO_COMPOSE_FILES_LIST="$C/files.list" \
      bash "$ROOT/scripts/parkio-prod-compose.sh" "$@" >"$TMP/out" 2>"$TMP/err"
    CRC=$?
    set -e
  }
  expect_image() { # expect_image NAME WANT_ID
    local got; got="$(web_image)"
    if [ "$got" = "$2" ]; then pass "real compose: $1"; else bad "real compose: $1 (container image ${got:0:19}, want ${2:0:19})"; fi
  }

  # C1 mutable tag moves to an unverified image after verification.
  reset_c; echo "docker tag $CB pwg.invalid/web:moving-$PROJ" >"$C/action"
  wrap_c up -d --no-build --no-deps web
  expect_image "tag moved after verification: wrapper deploys the VERIFIED image" "$CG"
  reset_c; echo "docker tag $CB pwg.invalid/web:moving-$PROJ" >"$C/action"
  PARKIO_SKIP_WEB_MAP_GUARD=I_ACCEPT_UNVERIFIED_WEB_IMAGE wrap_c up -d --no-build --no-deps web
  expect_image "control: without binding the moved tag deploys the unverified image" "$CB"

  # C2 model edited after verification (web image line rewritten).
  reset_c; echo "sed -i 's#image: .*#image: pwg.invalid/web:bad-$PROJ#' $C/base.yml" >"$C/action"
  wrap_c up -d --no-build --no-deps web
  expect_image "model edited after verification: wrapper deploys the VERIFIED image" "$CG"
  reset_c; echo "sed -i 's#image: .*#image: pwg.invalid/web:bad-$PROJ#' $C/base.yml" >"$C/action"
  PARKIO_SKIP_WEB_MAP_GUARD=I_ACCEPT_UNVERIFIED_WEB_IMAGE wrap_c up -d --no-build --no-deps web
  expect_image "control: without binding the edited model deploys the unverified image" "$CB"

  # C3 operator overlay forces pull_policy: always (registry .invalid would fail any pull).
  reset_c; printf 'services:\n  web:\n    pull_policy: always\n' >"$C/ov-pull.yml"
  wrap_c -f "$C/ov-pull.yml" up -d --no-build --no-deps web
  if [ "$CRC" -eq 0 ] && ! grep -q 'Pulling' "$TMP/out" "$TMP/err"; then
    pass "real compose: overlay pull_policy always is neutralised (no pull attempted)"
  else
    bad "real compose: overlay pull_policy always is neutralised (rc $CRC)"
  fi
  expect_image "overlay pull_policy always: verified image deployed" "$CG"
  reset_c
  PARKIO_SKIP_WEB_MAP_GUARD=I_ACCEPT_UNVERIFIED_WEB_IMAGE wrap_c -f "$C/ov-pull.yml" up -d --no-build --no-deps web
  if grep -q 'Pulling' "$TMP/out" "$TMP/err"; then
    pass "real compose: control: without binding the overlay pull_policy makes Compose pull"
  else
    bad "real compose: control: overlay pull_policy honoured without binding"
  fi

  # C4 operator overlay forces an implicit build (pull_policy: build) of the synthetic context.
  reset_c; printf 'services:\n  web:\n    pull_policy: build\n' >"$C/ov-build.yml"
  wrap_c -f "$C/ov-build.yml" up -d --no-deps web
  expect_image "overlay pull_policy build: no rebuild, verified image deployed" "$CG"
  reset_c
  PARKIO_SKIP_WEB_MAP_GUARD=I_ACCEPT_UNVERIFIED_WEB_IMAGE wrap_c -f "$C/ov-build.yml" up -d --no-deps web
  got="$(web_image)"
  if [ "$got" != "$CG" ] && [ "$got" != "none" ]; then pass "real compose: control: without binding the overlay rebuilds an unverified image"; else bad "real compose: control: overlay rebuild without binding (got ${got:0:19})"; fi

  # C5 effective platform selection.
  reset_c; printf 'services:\n  web:\n    platform: linux/arm64\n' >"$C/ov-plat.yml"
  wrap_c -f "$C/ov-plat.yml" up -d --no-build --no-deps web
  blocked_before_compose "model platform differing from the verified image is blocked by the guard before Compose" "compose model selects platform linux/arm64"
  reset_c
  DOCKER_DEFAULT_PLATFORM=linux/arm64 wrap_c up -d --no-build --no-deps web
  blocked_before_compose "DOCKER_DEFAULT_PLATFORM differing from the verified image is blocked by the guard before Compose" "DOCKER_DEFAULT_PLATFORM=linux/arm64 differs"

  # H2: an operator overlay intends the beta API; the verified production image is refused, through
  # the real docker create/cp of the bundle.
  reset_c; printf 'services:\n  web:\n    build:\n      args:\n        VITE_API_BASE_URL: %s\n' "$BETA_API" >"$C/ov-api.yml"
  wrap_c -f "$C/ov-api.yml" up -d --no-build --no-deps web
  blocked_before_compose "a web image built for another API than the env intends is refused before Compose (H2)" \
    "built to call $PROD_API, but this deploy's env intends $BETA_API"

  # C6 synthetic image selected: nothing is created.
  reset_c; base_model "pwg.invalid/web:bad-$PROJ"
  wrap_c up -d --no-build --no-deps web
  blocked_before_compose "synthetic web image is blocked before Compose, never created" "SYNTHETIC"

  # C7 shared deploy/rollback caller: parkio_compose_up with a tag move after verification.
  dc_up() {
    set +e
    PATH="$C/shim:$REAL_PATH" bash -c '
      set -euo pipefail
      source "$1/scripts/lib/deploy-common.sh"
      PARKIO_COMPOSE_FILES="-p $3 -f $2/base.yml"
      PARKIO_RUNTIME_SERVICES=(web)
      parkio_compose_up "$2/env"
    ' _ "$ROOT" "$C" "$PROJ" >"$TMP/out" 2>"$TMP/err"
    CRC=$?
    set -e
  }
  reset_c; echo "docker tag $CB pwg.invalid/web:moving-$PROJ" >"$C/action"
  dc_up
  expect_image "parkio_compose_up: tag moved after verification deploys the VERIFIED image" "$CG"
  reset_c; echo "docker tag $CB pwg.invalid/web:moving-$PROJ" >"$C/action"
  PARKIO_SKIP_WEB_MAP_GUARD=I_ACCEPT_UNVERIFIED_WEB_IMAGE dc_up
  expect_image "parkio_compose_up control: without binding the moved tag deploys the unverified image" "$CB"
  reset_c; echo "sed -i 's#image: .*#image: pwg.invalid/web:bad-$PROJ#' $C/base.yml" >"$C/action"
  dc_up
  expect_image "parkio_compose_up: model edited after verification deploys the VERIFIED image" "$CG"

  # C8 digest-pinned selection (production shape) through a throwaway local registry.
  # Needs plain-HTTP push to 127.0.0.1 (native Linux daemons, e.g. CI). Docker
  # Desktop's VM daemon cannot reach a host-loopback registry without daemon
  # config changes, so it is reported as SKIP there and FAIL anywhere else.
  set +e
  c8_ok=0
  if docker image inspect registry:2 >/dev/null 2>&1 || docker pull -q registry:2 >/dev/null 2>&1; then
    REG_CID="$(docker run -d --rm -p 127.0.0.1::5000 registry:2)"
    REG_PORT="$(docker port "$REG_CID" 5000/tcp | head -n1 | sed 's/.*://')"
    REG="127.0.0.1:$REG_PORT/pwg/web"
    for _ in $(seq 1 30); do curl -fsS "http://127.0.0.1:$REG_PORT/v2/" >/dev/null 2>&1 && break; sleep 0.5; done
    docker tag "$CG" "$REG:good" && docker push -q "$REG:good" >/dev/null 2>&1 && c8_ok=1
  fi
  set -e
  if [ "$c8_ok" -eq 1 ]; then
    GOOD_REF="$(docker image inspect -f '{{range .RepoDigests}}{{println .}}{{end}}' "$CG" | grep "^$REG@" | head -n1)"
    reset_c; base_model "$GOOD_REF"
    # Do not retag $REG:good to the bad image before the first digest-pinned up.
    # On current Docker Engine, moving the only floating tag for that repo can make
    # `name@sha256:…` unresolvable locally even though $CG still exists, which fails
    # the guard's "present locally" check before Compose starts.
    wrap_c up -d --no-build --no-deps web
    expect_image "digest-pinned web: verified manifest ref deployed" "$CG"
    if grep -q "bound=$GOOD_REF" "$TMP/out"; then pass "real compose: digest-pinned web is bound to its manifest ref"; else bad "real compose: digest-pinned web is bound to its manifest ref"; fi
    # Keep a second tag on $CG in the same repo before moving :good. On current
    # Docker Engine, clearing the only floating tag for that repository drops the
    # local name@sha256 association the guard needs, so a later guarded up would
    # BLOCK (false "no recreate") and the §9.3 hash check would abort under set -e.
    docker tag "$CG" "$REG:verified-c8"
    docker tag "$CB" "$REG:good"
    before="$("$REAL_DOCKER" inspect -f '{{.Id}}' "$PROJ-web-1" 2>/dev/null)"
    wrap_c up -d --no-build --no-deps web
    after="$("$REAL_DOCKER" inspect -f '{{.Id}}' "$PROJ-web-1" 2>/dev/null)"
    if [ -n "$before" ] && [ "$before" = "$after" ] && [ "$CRC" -eq 0 ]; then
      pass "real compose: repeated guarded up does not recreate a digest-pinned web"
    else
      bad "real compose: repeated guarded up recreated web or guard blocked (rc=$CRC)"
    fi
    # Activation check (RELEASE-PACKAGE §9.3): the binding must not change the web config hash.
    rm -f "$C/bind-check.yml"
    set +e
    docker compose -p "$PROJ" -f "$C/base.yml" config --format json >"$C/model-check.json" 2>"$C/model-check.err"
    model_rc=$?
    if [ "$model_rc" -eq 0 ]; then
      bash "$GUARD" --compose-config-json "$C/model-check.json" --bind-override-out "$C/bind-check.yml" >"$TMP/out" 2>"$TMP/err"
      guard_rc=$?
    else
      guard_rc=1
      printf 'compose config --format json failed (rc=%s)\n' "$model_rc" >"$TMP/err"
      cat "$C/model-check.err" >>"$TMP/err" 2>/dev/null || true
    fi
    h1="$(docker compose -p "$PROJ" -f "$C/base.yml" config --hash web 2>"$C/hash1.err")"
    h1_rc=$?
    h2=""
    h2_rc=1
    if [ -s "$C/bind-check.yml" ]; then
      h2="$(docker compose -p "$PROJ" -f "$C/base.yml" -f "$C/bind-check.yml" config --hash web 2>"$C/hash2.err")"
      h2_rc=$?
    fi
    set -e
    if [ "$guard_rc" -eq 0 ] && [ "$h1_rc" -eq 0 ] && [ "$h2_rc" -eq 0 ] && [ -n "$h1" ] && [ "$h1" = "$h2" ]; then
      pass "real compose: config --hash web is unchanged by a digest binding (no-recreate check)"
    else
      bad "real compose: config --hash web unchanged by digest binding (guard_rc=$guard_rc h1_rc=$h1_rc h2_rc=$h2_rc '$h1' vs '$h2')"
    fi
  elif docker info --format '{{.OperatingSystem}}' 2>/dev/null | grep -q 'Docker Desktop'; then
    echo "SKIP C8 digest-pinned registry scenario: Docker Desktop cannot push to a host-loopback registry"
  else
    bad "real compose: local registry push failed for the digest-pinned scenario"
  fi
else
  if [ "${PARKIO_GUARD_TEST_REQUIRE_DOCKER:-0}" = "1" ]; then
    TESTS=$((TESTS + 1)); FAILED=$((FAILED + 1))
    echo "FAIL real docker compose required (PARKIO_GUARD_TEST_REQUIRE_DOCKER=1) but unavailable"
  else
    echo "SKIP Part C: docker compose not available"
  fi
fi

if [ "$FAILED" -gt 0 ]; then
  echo "=== RESULT: FAIL — $FAILED of $TESTS assertions failed ==="
  exit 1
fi
echo "=== RESULT: PASS — all $TESTS assertions passed ==="
exit 0
