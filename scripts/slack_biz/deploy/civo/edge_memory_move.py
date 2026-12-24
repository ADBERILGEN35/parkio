"""The one-way rise of Caddy's memory limit from 96 MiB to the 256 MiB of the hosted-beta overlay
(docker/docker-compose.azure-hosted-beta.yml no longer lowers it), for the slack-biz Compose integration
check (validate-compose-integration.sh).

accepted(base_services, head_services) -> True when caddy renders 96 MiB on the base and 256 MiB on the head
without_limit(services) -> a copy of services without caddy's mem_limit

The check then compares caddy without this one key. Every other difference of caddy still fails, as do
another limit, a later change of this one (the base then renders 256 MiB), the way back and the same
change on another service.
"""
import copy

BASE_MEM_LIMIT = 96 * 1024 * 1024
HEAD_MEM_LIMIT = 256 * 1024 * 1024


def _limit(services):
    return int((services.get("caddy") or {}).get("mem_limit") or 0)


def accepted(base_services, head_services):
    return _limit(base_services) == BASE_MEM_LIMIT and _limit(head_services) == HEAD_MEM_LIMIT


def without_limit(services):
    services = copy.deepcopy(services)
    services["caddy"].pop("mem_limit", None)
    return services
