#!/usr/bin/env bash
# Package Hostinger marketing zips from a fixed source tree.
#   staged  — signup unavailable (no mock success); confirm/unsubscribe stay api
#   launch  — signup api; ?waitlistMock=1 cannot enable fake success
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:?usage: $0 <staged|launch> [outdir]}"
OUTDIR="${2:-$ROOT/dist/marketing-bundles}"
case "$MODE" in
  staged) LANDING_META=unavailable ;;
  launch) LANDING_META=api ;;
  *)
    echo "unknown mode: $MODE" >&2
    exit 2
    ;;
esac
if [[ -n "$(git -C "$ROOT" status --porcelain -- web/marketing)" ]]; then
  echo "web/marketing has changes that are not committed; the package holds the last commit only." >&2
  exit 1
fi
SHA="$(git -C "$ROOT" rev-parse HEAD)"
mkdir -p "$OUTDIR"
STAGE="$OUTDIR/work-$MODE-$$"
rm -rf "$STAGE"
mkdir -p "$STAGE"
# The committed files, with the line ends git recorded: a Windows checkout has CRLF in the working tree, and
# the manifest names the commit.
git -C "$ROOT" -c core.autocrlf=false -c core.eol=lf archive "$SHA" web/marketing \
  | (cd "$STAGE" && tar -x --strip-components=2)

# Never ship unit tests or local-only notes as required runtime.
find "$STAGE" -maxdepth 1 -type f -name '*.test.mjs' -delete

python3 - "$STAGE/index.html" "$LANDING_META" <<'PY'
import re, sys
path, mode = sys.argv[1:]
# Bytes, so that nothing but the value changes (text mode writes CRLF on Windows).
with open(path, "rb") as page:
    html = page.read()
html, n = re.subn(
    rb'(<meta name="parkio-waitlist-mode" content=")[^"]*(")',
    rb"\g<1>" + mode.encode() + rb"\g<2>",
    html,
    count=1,
)
if n != 1:
    raise SystemExit(f"failed to set waitlist mode={mode}")
with open(path, "wb") as page:
    page.write(html)
PY

# Confirm/unsubscribe must remain api in both bundles.
for page in "$STAGE/waitlist/confirm/index.html" "$STAGE/waitlist/unsubscribe/index.html"; do
  grep -q 'parkio-waitlist-mode" content="api"' "$page"
done

# Production safety: waitlist.js must ignore query mock when meta is api/unavailable.
grep -q 'Production/api bundles must never honor' "$STAGE/waitlist.js"

ZIP="$OUTDIR/parkio-marketing-${MODE}-${SHA:0:12}.zip"
rm -f "$ZIP"
# python3 and not zip or tar: zip is missing on some machines, and GNU tar cannot write a zip. Sorted names and
# the commit's time: the same commit gives the same file.
python3 - "$STAGE" "$ZIP" "$(git -C "$ROOT" log -1 --format=%ct "$SHA")" <<'PY'
import sys, time, zipfile
from pathlib import Path
stage, target, committed = Path(sys.argv[1]), sys.argv[2], time.gmtime(int(sys.argv[3]))[:6]
with zipfile.ZipFile(target, "w") as archive:
    for path in sorted(p for p in stage.rglob("*") if p.is_file()):
        entry = zipfile.ZipInfo(path.relative_to(stage).as_posix(), committed)
        entry.create_system = 3  # Unix, so that the mode below counts
        entry.external_attr = 0o100644 << 16
        archive.writestr(entry, path.read_bytes(), zipfile.ZIP_DEFLATED)
PY

HASH=""
if command -v sha256sum >/dev/null 2>&1; then
  HASH="$(sha256sum "$ZIP" | awk '{print $1}')"
elif command -v shasum >/dev/null 2>&1; then
  HASH="$(shasum -a 256 "$ZIP" | awk '{print $1}')"
else
  HASH="$(python3 -c "import hashlib,sys;print(hashlib.sha256(open(sys.argv[1],'rb').read()).hexdigest())" "$ZIP")"
fi

MANIFEST="$OUTDIR/parkio-marketing-${MODE}-${SHA:0:12}.MANIFEST.txt"
{
  echo "mode=$MODE"
  echo "source_sha=$SHA"
  echo "zip=$ZIP"
  echo "zip_sha256=$HASH"
  echo "landing_meta=$(grep -o 'parkio-waitlist-mode" content="[^"]*"' "$STAGE/index.html" | head -1)"
  echo "confirm_meta=api"
  echo "unsubscribe_meta=api"
  echo "query_mock_bypass=disabled_for_api_and_unavailable"
} > "$MANIFEST"

rm -rf "$STAGE"
echo "PACKAGED $MODE -> $ZIP"
echo "MANIFEST $MANIFEST"
cat "$MANIFEST"
