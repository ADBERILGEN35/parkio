# shellcheck shell=sh
# Redis memory limit checks shared by scripts/preflight-hosted-beta.sh (the env file value) and
# scripts/validate-hosted-beta-compose.sh (the rendered redis command). POSIX sh, no other tools.
#
# docker/docker-compose.yml starts redis-server with --maxmemory ${PARKIO_REDIS_MAXMEMORY:-256mb}
# --maxmemory-policy noeviction. The limit must stay below the container's memory limit: a Redis that
# grows to the container limit is killed and replays the same keys from its AOF. 0 is Redis's "no limit",
# accepted with a warning (the owner's way back, docs/operations/alert-response-runbook.md#redismemoryhigh).

PARKIO_REDIS_MAXMEMORY_DEFAULT=256mb

# redis_memory_bytes VALUE prints VALUE in bytes as redis-server reads a memory setting: a whole number
# with no unit or b (bytes), k/m/g (powers of 1000) or kb/mb/gb (powers of 1024), any case. Returns 1
# for anything else, which redis-server would refuse at start, and for a size of 1 EB (10^18 bytes) or
# more, which no host has and which shell arithmetic could not hold.
redis_memory_bytes() {
  rmb_v=$1
  case $rmb_v in
    ''|*[!0-9A-Za-z]*) return 1 ;;
  esac
  rmb_num=${rmb_v%%[!0-9]*}
  rmb_unit=${rmb_v#"$rmb_num"}
  [ -n "$rmb_num" ] || return 1
  # Leading zeros would make the shell read the number as octal.
  rmb_num=$(printf '%s' "$rmb_num" | sed 's/^0*//')
  # The digits allowed per unit keep every product below 1.1 * 10^18, under 2^63.
  case $rmb_unit in
    ''|[bB]) rmb_mul=1; rmb_max=18 ;;
    [kK]) rmb_mul=1000; rmb_max=15 ;;
    [kK][bB]) rmb_mul=1024; rmb_max=15 ;;
    [mM]) rmb_mul=1000000; rmb_max=12 ;;
    [mM][bB]) rmb_mul=1048576; rmb_max=12 ;;
    [gG]) rmb_mul=1000000000; rmb_max=9 ;;
    [gG][bB]) rmb_mul=1073741824; rmb_max=9 ;;
    *) return 1 ;;
  esac
  [ "${#rmb_num}" -le "$rmb_max" ] || return 1
  printf '%s\n' "$(( ${rmb_num:-0} * rmb_mul ))"
}

# docker_memory_bytes VALUE prints a Compose memory limit (mem_limit: 384m, or the bytes Compose renders)
# in bytes: b, k, m, g are powers of 1024 for Docker, with an optional trailing b. Returns 1 otherwise.
docker_memory_bytes() {
  dmb_v=$1
  case $dmb_v in
    ''|*[!0-9A-Za-z]*) return 1 ;;
  esac
  dmb_num=${dmb_v%%[!0-9]*}
  dmb_unit=${dmb_v#"$dmb_num"}
  [ -n "$dmb_num" ] || return 1
  dmb_num=$(printf '%s' "$dmb_num" | sed 's/^0*//')
  case $dmb_unit in
    ''|[bB]) dmb_mul=1; dmb_max=18 ;;
    [kK]|[kK][bB]) dmb_mul=1024; dmb_max=15 ;;
    [mM]|[mM][bB]) dmb_mul=1048576; dmb_max=12 ;;
    [gG]|[gG][bB]) dmb_mul=1073741824; dmb_max=9 ;;
    *) return 1 ;;
  esac
  [ "${#dmb_num}" -le "$dmb_max" ] || return 1
  printf '%s\n' "$(( ${dmb_num:-0} * dmb_mul ))"
}

# redis_memory_verdict VALUE CONTAINER_LIMIT_BYTES sets RM_MESSAGE and returns 0 (fine), 1 (refuse) or
# 2 (warn: no limit). An empty CONTAINER_LIMIT_BYTES skips the comparison with the container.
redis_memory_verdict() {
  if ! rmv_bytes=$(redis_memory_bytes "$1"); then
    RM_MESSAGE="'$1' is not a memory size redis-server accepts, or is 1 EB or more (a whole number with b, k, kb, m, mb, g or gb, such as 256mb)"
    return 1
  fi
  if [ "$rmv_bytes" -eq 0 ]; then
    RM_MESSAGE="0 switches the Redis memory limit off: Redis grows until the container's memory limit kills it"
    return 2
  fi
  if [ -n "$2" ] && [ "$rmv_bytes" -ge "$2" ]; then
    RM_MESSAGE="$1 ($rmv_bytes bytes) is not below the redis container's memory limit ($2 bytes): the container would be killed before Redis refuses a write"
    return 1
  fi
  RM_MESSAGE="$1 ($rmv_bytes bytes)"
  return 0
}

# redis_rendered_command_verdict JSON checks `docker compose config --format json redis`: every
# `exec redis-server` line of the command carries --maxmemory <value> --maxmemory-policy noeviction with
# the same value, and that value passes redis_memory_verdict against the rendered mem_limit. Sets
# RM_MESSAGE and returns as redis_memory_verdict does.
redis_rendered_command_verdict() {
  rrc_json=$1
  # In the JSON the command's lines are joined by the two characters \n, so [^\\] stays on one line.
  rrc_execs=$(printf '%s' "$rrc_json" | grep -o 'exec redis-server[^\\"]*' || true)
  if [ -z "$rrc_execs" ]; then
    RM_MESSAGE="the rendered redis command has no 'exec redis-server' line"
    return 1
  fi
  rrc_value=
  rrc_lines=0
  rrc_ok=0
  while IFS= read -r rrc_line; do
    [ -n "$rrc_line" ] || continue
    rrc_lines=$((rrc_lines + 1))
    rrc_this=$(printf '%s\n' "$rrc_line" | sed -n 's/.* --maxmemory \([^ ]*\) --maxmemory-policy noeviction\( .*\)\{0,1\}$/\1/p')
    if [ -z "$rrc_this" ]; then
      RM_MESSAGE="a rendered redis-server line lacks '--maxmemory <size> --maxmemory-policy noeviction': $rrc_line"
      return 1
    fi
    if [ -n "$rrc_value" ] && [ "$rrc_this" != "$rrc_value" ]; then
      RM_MESSAGE="the redis-server lines carry different limits ('$rrc_value' and '$rrc_this')"
      return 1
    fi
    rrc_value=$rrc_this
    rrc_ok=$((rrc_ok + 1))
  done <<EOF
$rrc_execs
EOF
  case $(printf '%s' "$rrc_json" | grep -o -- '--maxmemory-policy [a-z-]*' | sort -u) in
    '--maxmemory-policy noeviction') ;;
    *)
      RM_MESSAGE="the rendered redis command names a maxmemory policy other than noeviction"
      return 1 ;;
  esac
  rrc_limit=$(printf '%s' "$rrc_json" | grep -o '"mem_limit": *"[^"]*"' | sed -n 1p | sed 's/.*: *"\(.*\)"/\1/')
  rrc_limit_bytes=
  if [ -n "$rrc_limit" ]; then
    if ! rrc_limit_bytes=$(docker_memory_bytes "$rrc_limit"); then
      RM_MESSAGE="the rendered redis mem_limit '$rrc_limit' cannot be read"
      return 1
    fi
  fi
  redis_memory_verdict "$rrc_value" "$rrc_limit_bytes"
  rrc_rc=$?
  RM_MESSAGE="$RM_MESSAGE; $rrc_ok redis-server line(s), policy noeviction, container limit ${rrc_limit:-none}"
  return "$rrc_rc"
}
