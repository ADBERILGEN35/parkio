# media-service storage account

media-service signs in to MinIO with its own account, limited to the objects of the media bucket. The one-shot `minio-setup` in `docker/docker-compose.yml` creates the account and its policy, `parkio-media-service`, and updates both every time it runs. Backup, restore and recovery-drill scripts keep using the root account.

| Env file | Meaning |
|---|---|
| `MINIO_MEDIA_USER` | Account name, default `parkio-media`. Must differ from `MINIO_ROOT_USER`. Not a secret |
| `MINIO_MEDIA_PASSWORD` | Required, at least 16 characters, different from `MINIO_ROOT_PASSWORD` |

## What the policy allows

| Action | On | Why media-service needs it |
|---|---|---|
| `s3:ListBucketVersions` | the bucket | Photo deletion and account erasure list every version and delete marker of a key before they report it gone |
| `s3:PutObject` | its objects | Uploads, always a single request |
| `s3:GetObject` | its objects | Presigned photo URLs, reading a photo for the AI check, and the HEAD that confirms a key is gone |
| `s3:DeleteObject` | its objects | Deletion by version id. This is the action both MinIO versions check |
| `s3:DeleteObjectVersion` | its objects | The S3 name for the same delete. Neither MinIO version checks it today, so it grants nothing extra; it keeps erasure working if a later one does |
| Deny `admin:*` | everything | Without it, MinIO lets every account create access keys for itself and change its own password |

Left out on purpose:
- **Bucket calls:** media-service makes none at startup or in health checks, and its region is configured, so it never asks for the bucket location.
- **Object lock:** it sets no retention and never bypasses one. Erasure of a retained version stays pending and reports the refusal.

If the storage code starts to use another S3 call, add its action to the policy in the same PR. `MediaInfrastructureIntegrationTest`, `MediaErasureVersionedBucketIT` and `MediaErasureObjectLockBucketIT` run the service with the account that the real `minio-setup` script creates.

## Switch an existing host

The order matters: the account has to exist before media-service uses it. Run the commands in the shell of [Commands on the production host](../../HOSTED-BETA-RUNBOOK.md#commands-on-the-production-host).

1. **Before the release**, add the two lines to the host's env file. The running release ignores them. Without the password, the new release's compose files refuse every command and change nothing. Generate it with `openssl rand -hex 24`.
   ```bash
   MINIO_MEDIA_USER=parkio-media
   MINIO_MEDIA_PASSWORD=<the generated value>
   ```
   Azure invite-production renders its env file from Key Vault: add a secret named `minio-media-password` there. Do not rerun `provision-invite-production-secrets.sh` for this, because it replaces every secret.
2. **Check out the release and create the account.** media-service keeps running on its old keys. `docker wait` must print `0`, and the log must end with `ready.`
   ```bash
   ./scripts/parkio-prod-compose.sh up -d --no-build --no-deps minio-setup
   docker wait parkio-minio-setup
   docker logs --tail 3 parkio-minio-setup
   ```
3. **Start media-service with the account.**
   ```bash
   ./scripts/parkio-prod-compose.sh up -d --no-build --no-deps media-service
   ```
4. **Check in the app:** an existing photo opens, a new photo uploads and opens, and deleting it works. The media-service log shows no `Access Denied`.

A deploy that starts the whole stack does steps 2 and 3 by itself, because media-service waits for `minio-setup`.

## Going back

- **To an older release:** works without any change. Its compose files give media-service the root account, which this switch does not touch. The extra env lines and the unused account do no harm.
- **To an older media-service image with these compose files:** works with the account for the two images recorded in `docker/docker-compose.gmp-release-pins.yml` on 2026-12-03, whose storage code is the same as this release's. Start an older image with its own compose files.
- **Photo URLs already handed out** stay valid in both directions until they expire, because both accounts keep working.

## Rotating the password

Changing the password of the same account breaks uploads and open photo URLs until media-service restarts. To avoid that, set a new `MINIO_MEDIA_USER` together with a new password and repeat steps 2 to 4. Once the old photo URLs have expired, remove the old account with `mc admin user remove`.

## After a new or emptied MinIO volume

Accounts are stored in MinIO's own volume, and the backup mirror holds only the photos. Run step 2 before media-service starts.
