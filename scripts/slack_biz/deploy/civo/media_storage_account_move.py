"""The one-way move of media-service from MinIO's root account to its own account
(docs/operations/media-storage-account.md), for the slack-biz Compose integration check
(validate-compose-integration.sh).

accepted(base_services, head_services) -> True when the rendered services show exactly that move
without_move(services) -> a copy of services without the keys the move changes

The move is accepted only when the base's minio-setup knows no media account and its media-service
signs in with the root pair of the base's minio, and the head's media-service signs in with the pair
its minio-setup creates, under a user name that is not root's. The check then compares media-service
without its two storage keys, and minio-setup without its script, its two new variables and its memory
limit, which must be 64 MiB on the base and 128 MiB on the head. Every other difference of the two
services still fails, as does any later change of these keys (the base then knows the media account).
"""
import copy

ACCOUNT = ("MINIO_MEDIA_USER", "MINIO_MEDIA_PASSWORD")
ROOT = ("MINIO_ROOT_USER", "MINIO_ROOT_PASSWORD")
STORAGE = ("PARKIO_MEDIA_STORAGE_ACCESS_KEY", "PARKIO_MEDIA_STORAGE_SECRET_KEY")
BASE_MEM_LIMIT = 64 * 1024 * 1024
HEAD_MEM_LIMIT = 128 * 1024 * 1024


def _values(services, service, keys):
    env = (services.get(service) or {}).get("environment") or {}
    return [env.get(key) for key in keys]


def _mem_limit(services):
    return int((services.get("minio-setup") or {}).get("mem_limit") or 0)


def accepted(base_services, head_services):
    account = _values(head_services, "minio-setup", ACCOUNT)
    root = _values(base_services, "minio", ROOT)
    return (_values(base_services, "minio-setup", ACCOUNT) == [None, None]
            and all(root) and _values(base_services, "media-service", STORAGE) == root
            and all(account) and _values(head_services, "media-service", STORAGE) == account
            and account[0] != _values(head_services, "minio", ROOT)[0]
            and _mem_limit(base_services) == BASE_MEM_LIMIT
            and _mem_limit(head_services) == HEAD_MEM_LIMIT)


def without_move(services):
    services = copy.deepcopy(services)
    for key in STORAGE:
        services["media-service"]["environment"].pop(key, None)
    for key in ACCOUNT:
        services["minio-setup"]["environment"].pop(key, None)
    for key in ("entrypoint", "command", "mem_limit"):
        services["minio-setup"].pop(key, None)
    return services
