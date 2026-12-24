# shellcheck shell=bash
# The edge serves the gateway on the API host and on the web host's /api/ route with one snippet,
# parkio_gateway_api, so the body caps, the response headers, the actuator block and the forwarded-header
# rules cannot differ between the two (owner decision D-F4, docs/operations/web-same-origin-api.md).
# Used by scripts/validate-hosted-beta-compose.sh; tested by scripts/test-caddy-gateway-snippet.sh.
#
#   caddy_gateway_snippet_check CADDYFILE
# Prints one ERROR line per drift to stderr; returns 0 when there is none, 1 otherwise.
#
# The Caddyfile is read as Caddy reads it: comment lines and indentation do not count, nesting comes
# from braces ({$VAR} and {placeholder} tokens balance on their own line). What it checks:
#   - the top-level blocks are exactly the global options, the snippet and the three sites, so no
#     path-scoped site block ({$PARKIO_WEB_DOMAIN}/api/... { }) can take paths from a host;
#   - the snippet is exactly PARKIO_GATEWAY_SNIPPET below (whole trimmed lines, in order): every
#     header_up line, the blocked actuator paths, the body caps and the headers are pinned;
#   - the API host holds only `import parkio_gateway_api`;
#   - the web host holds only `handle /api/* { import parkio_gateway_api }` and `handle { ... }` (the
#     SPA): no site-level directive (redir, header, matchers) can act before or beside the two handles,
#     and /api is named only on the handle line;
#   - header_up and gateway-service appear only in the snippet.
# A change to the snippet itself is a change to this list: review both together.

PARKIO_GATEWAY_SNIPPET='encode zstd gzip
@upload_body path /api/v1/media/upload
request_body @upload_body {
max_size {$PARKIO_MAX_UPLOAD_SIZE:25MB}
}
@other_body not path /api/v1/media/upload
request_body @other_body {
max_size {$PARKIO_MAX_JSON_BODY_SIZE:1MB}
}
header {
Strict-Transport-Security "{$PARKIO_HSTS_HEADER_VALUE:max-age=31536000; includeSubDomains}"
X-Content-Type-Options "nosniff"
Referrer-Policy "strict-origin-when-cross-origin"
-Server
-Via
}
@blocked_actuator path /actuator/info /actuator/env /actuator/configprops /actuator/env/* /actuator/configprops/* /actuator/prometheus /actuator/prometheus/*
handle @blocked_actuator {
respond 404
}
handle {
reverse_proxy gateway-service:8080 {
header_up X-Parkio-Edge-Relay 1
header_up -Forwarded
header_up -X-Forwarded-Prefix
header_up -X-Forwarded-Port
header_up -X-Forwarded-Ssl
}
}
'

caddy_gateway_snippet_check() {
  local file="$1" report
  report="$(tr -d '\r' < "$file" | PARKIO_GATEWAY_SNIPPET="$PARKIO_GATEWAY_SNIPPET" awk -v file="$file" '
    function trim(s) { sub(/^[ \t]+/, "", s); sub(/[ \t]+$/, "", s); return s }
    function err(m) { print "ERROR: " file ": " m; bad = 1 }
    BEGIN {
      SNIP = "(parkio_gateway_api) {"; WEB = "{$PARKIO_WEB_DOMAIN} {"; API = "{$PARKIO_DOMAIN} {"
      MEDIA = "{$PARKIO_MEDIA_DOMAIN} {"
      want[1] = "{"; want[2] = SNIP; want[3] = WEB; want[4] = API; want[5] = MEDIA
    }
    {
      line = trim($0)
      if (line == "" || line ~ /^#/) next
      # Braces outside placeholders give the nesting; a line that starts with } closes one level first.
      bare = line
      gsub(/\{\$[^}]*\}/, "", bare)
      gsub(/\{[A-Za-z0-9_.:-]+\}/, "", bare)
      opens = gsub(/\{/, "{", bare); closes = gsub(/\}/, "}", bare)
      level = (line ~ /^\}/) ? depth - 1 : depth
      if (depth == 0) block = line
      depth += opens - closes
      if (depth < 0) { err("a closing brace without its block"); depth = 0 }
      if (level == 0 && line != "}") tops[++ntop] = line
      if (block != SNIP && (line ~ /(^|[ \t])header_up([ \t]|$)/ || line ~ /gateway-service/))
        err("header_up or gateway-service outside the parkio_gateway_api snippet: " line)
      if (level < 1) next
      if (block == SNIP) snippet = snippet line "\n"
      if (block == API) apihost = apihost line "\n"
      if (block == WEB) {
        if (tolower(line) ~ /(^|[ \t])\/api/) webapi++
        if (level == 1) webtop = webtop line "\n"
        if (level == 1 && line == "handle /api/* {") inapi = 1
        else if (level == 1 && inapi && line == "}") inapi = 0
        else if (inapi) apibody = apibody line "\n"
      }
    }
    END {
      if (depth != 0) err("unbalanced braces at the end of the file")
      if (ntop != 5) err("the top-level blocks must be exactly the global options, the snippet and the three sites; found " ntop)
      for (i = 1; i <= ntop; i++) {
        found = 0
        for (j = 1; j <= 5; j++) if (tops[i] == want[j] && !seen[j]) { seen[j] = 1; found = 1; break }
        if (!found) err("unexpected top-level block: " tops[i])
      }
      if (snippet != ENVIRON["PARKIO_GATEWAY_SNIPPET"])
        err("the parkio_gateway_api snippet differs from PARKIO_GATEWAY_SNIPPET in scripts/lib/caddy-gateway-snippet.sh")
      if (apihost != "import parkio_gateway_api\n") err("the API host must be exactly import parkio_gateway_api")
      if (webtop != "handle /api/* {\n}\nhandle {\n}\n")
        err("the web host must hold only handle /api/* { import parkio_gateway_api } and the SPA handle { }")
      if (apibody != "import parkio_gateway_api\n") err("the web host route /api/* must be exactly import parkio_gateway_api")
      if (webapi != 1) err("the web host names /api outside its handle /api/* line")
    }')"
  [ -z "$report" ] && return 0
  printf '%s\n' "$report" >&2
  return 1
}
