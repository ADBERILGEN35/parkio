# Host restart runbook

For a planned restart of the production machine: a new kernel, or a system update that asks for one. The restart stops
every container at once and starts them again by itself. The API is away for **5 to 12 minutes**; what was saved stays.

To put new versions of the apps into production, see [production-release-runbook.md](production-release-runbook.md): that
needs no restart of the machine.

## When

- **Between 02:00 and 03:00 UTC** (05:00 to 06:00 in Istanbul).
- Not between 03:30 and 04:15 UTC: the nightly backup and the clean-up of old readings run.
- Not between 05:00 and 07:55 UTC: Smart Return asks people for their plans of the day.
- Not while a photo waits for its check. It would wait past its limit and end as "could not be reviewed".
- **Only when somebody who can sign in to the Google Cloud console is there in that hour.** The machine shows no boot
  menu (GRUB waits 0 seconds). When it does not come back, its serial console, a start and an older kernel are within
  reach only there.

## Before

Two short helpers for this page. Type them again after the restart, in the new session:

```bash
am() { docker exec parkio-alertmanager amtool --alertmanager.url=http://127.0.0.1:9093 "$@"; }
q()  { docker exec parkio-prometheus promtool query instant http://127.0.0.1:9090 "$1"; }
```

**1. The last backup is complete, unchanged and stored outside the machine.** The last line is `good: <stamp>`:

```bash
sudo bash -c 'cd /var/backups/parkio && s="$(ls -1d 20*Z | tail -1)" && ls -d "$s/COMPLETE" "$s.offsite-receipt.json" &&
  cd "$s" && sha256sum -c SHA256SUMS --strict --quiet && echo "good: $s"'
```

**2. The machine can start by itself.**

```bash
systemctl is-enabled ssh.socket docker             # enabled, enabled (ssh is started by its socket)
sudo dpkg --audit                                  # nothing: no half installed package
systemctl --failed --no-legend                     # nothing
ls -1 /boot/vmlinuz-* /boot/initrd.img-* | sort -V # the newest version has both files, and an older version is there too
df -h / /boot                                      # room on both
apt-mark showhold                                  # Docker's packages: an upgrade of Docker restarts every container
uname -r; swapon --show                            # write both down
systemctl is-enabled parkio-nr-log-source.service parkio-nr-log-continuous.service \
  parkio-nr-log-continuous-guard.timer parkio-nr-gate-probe.timer                   # disabled, four times
```

The last line is about the log transport to New Relic. It is off ([record](new-relic-log-continuous-operation.md)), and with
all four units disabled a restart starts nothing of it. One of them is enabled: a restart would start it, so
`sudo systemctl disable --now` it first. Switching the transport on is a decision of its own, not a part of a restart.

**3. Every container comes back.** A container that somebody stopped by hand (`docker stop`, `compose stop`) stays off
after the restart.

```bash
docker ps -a --filter label=com.docker.compose.project=parkio --format '{{.Names}} {{.State}}' | sort > ~/before-restart.txt
grep -c ' running$' ~/before-restart.txt; grep -v ' running$' ~/before-restart.txt    # 31; parkio-minio-setup exited
docker inspect --format '{{.HostConfig.RestartPolicy.Name}} {{.Name}}' \
  $(docker ps -aq --filter label=com.docker.compose.project=parkio) | grep -v '^unless-stopped '    # no /parkio-minio-setup
```

`parkio-minio-setup` runs once and ends; it is the only one that is not running.

**4. Nothing is waiting.** The first prints one line with `=> 0`, the others print nothing:

```bash
q 'sum(clamp_min(kafka_consumergroup_lag{consumergroup=~"parkio\\..+"}, 0))'      # -1: nothing was read there yet
q 'parkio_outbox_oldest_unpublished_age_seconds > 60'
q 'parkio_outbox_deadlettered_count > 0'
q 'parkio_parking_moderation_pending_count > 0'
```

**5. What else goes live with the restart.** A container reads its files from the machine when it starts, and keeps them until
the next start. After a release, or while [step 8 of it](production-release-runbook.md#8-everything-else-only-when-it-changed)
waits, a file of the checkout can be newer than what runs. This prints each such file; often there is none:

```bash
sudo bash <<'EOF'
docker ps --filter label=com.docker.compose.project=parkio --format '{{.Names}}' | while read -r c; do
  docker inspect --format '{{range .Mounts}}{{if eq .Type "bind"}}{{.Source}} {{.Destination}}{{"\n"}}{{end}}{{end}}' "$c" |
    while read -r file inside; do
      [ ! -f "$file" ] || docker exec "$c" cat "$inside" 2>/dev/null | cmp -s - "$file" || echo "$c $inside $file"
    done
done
EOF
```

What is new in a file of that list, here in the alert rules:

```bash
docker exec parkio-prometheus cat /etc/prometheus/alerts.yml | sudo diff - /opt/parkio/docker/prometheus/alerts.yml
```

- Only what is meant to go live may be there. Otherwise do not restart before that is settled.
- New or changed alert rules change what the team's channel receives: that needs the owner's yes.
- A changed `Caddyfile` goes live before the restart, with the check of step 8. With a wrong one, no address answers.

**6. A silence for the alerts that the restart causes.** It ends by itself after an hour:

```bash
am silence add --author=operator --duration=60m --comment="planned restart of the machine" \
  'alertname=~"GatewayDown|CoreServiceDown|ServiceDown|PublicAddressDown|PostgresDown|RedisDown|MinIODown|KafkaBrokerUnavailable|KafkaExporterDown|ClamAVDown|HostHighCpuUsage|HostHighCpuUsageCritical|Municipal.*Recovered"'
am silence query     # the new silence, with the time when it ends
```

| Alerts | Why the restart causes them |
|---|---|
| `GatewayDown`, `CoreServiceDown` for the nine other services, `ServiceDown` | Always. Prometheus is back within a minute, the services need 4 to 10, the rules wait 2 |
| `PublicAddressDown` | The address of the API fails for longer than 5 minutes |
| `PostgresDown`, `RedisDown`, `MinIODown`, `KafkaBrokerUnavailable`, `KafkaExporterDown`, `ClamAVDown` | Only when the start beside ten services takes longer than their 2 minutes (ClamAV: 5) |
| `HostHighCpuUsage`, `HostHighCpuUsageCritical` | Only when the start keeps both processors busy for more than 10 minutes |
| `Municipal…Recovered` | A city update that the stop broke off counts as failed; the next good one is reported as "recovered" |

- Any other alert is real and is sent.
- What comes and goes under the silence is not sent afterwards. What still fires when the silence ends is sent then.
- The silence is kept on the volume `parkio_alertmanager-data`. Alertmanager writes it there when it is stopped, and
  every 15 minutes: a normal restart keeps it, a hard stop can lose it.
- Do not stop Alertmanager instead. It stays off after the restart when nobody thinks of it.
- A check outside the machine (an uptime monitor, a [heartbeat](alerting.md#heartbeat)) knows nothing of this silence.
  When one is switched on, pause it on its own page.

## Restart

```bash
sudo systemctl reboot
```

- Do not stop anything by hand first. Docker stops all containers at the same moment: the services get 30 seconds to
  finish their requests, Kafka and the databases 60.
- Never "Reset" in the console while the machine still answers. That is a hard stop: nothing gets its time to finish, and a
  silence made a moment ago can be lost.

## What happens

Docker starts everything at once and in no order: `depends_on` counts only when Compose starts the containers.

- A container may say `unhealthy` after about 4 minutes and become healthy later. Nothing restarts it for that.
- A service that asks its database too early ends and is started again. One or two restarts are normal, more is a loop.
  Only `parkio-kafka-exporter` ends again and again until Kafka answers (23 times on 2026-12-24).
- Until ClamAV is ready, a new photo gets the answer 503.

Measured on this machine on 2026-11-23, when the groups were started one after the other: databases, Redis, MinIO and
Kafka 46 seconds, ClamAV 31 seconds, five services 4 min 12 s, the other five 4 min 2 s. After a restart they share the two
processors.

## After

Sign in again, type the two helpers, and go on in this order.

**1. The silence, at once.** The first alerts would be sent about 3 minutes after the machine is back.

```bash
am silence query
```

Is it missing, add it again with the command above. Only when that fails too, `docker stop parkio-alertmanager` and start it
as the very last step (`docker start parkio-alertmanager`).

**2. The machine.**

```bash
uname -r; swapon --show                       # the new kernel; the same swap as before
systemctl --failed --no-legend                # nothing
systemctl is-active parkio-slack-biz-worker.service parkio-slack-biz-waitlist-consumer.service \
  parkio-slack-biz-textfile-export.timer      # active, active, active
systemctl is-active parkio-nr-log-source.service parkio-nr-log-continuous.service \
  parkio-nr-log-continuous-guard.timer parkio-nr-gate-probe.timer                   # inactive, four times
```

**3. The containers.** Repeat until the first command prints `same as before` and the second prints nothing:

```bash
docker ps -a --filter label=com.docker.compose.project=parkio --format '{{.Names}} {{.State}}' | sort \
  | diff ~/before-restart.txt - && echo "same as before"
docker ps --filter label=com.docker.compose.project=parkio --format '{{.Names}} {{.Status}}' | grep -E 'starting|unhealthy|seconds'
docker inspect --format '{{.RestartCount}} {{.Name}}' $(docker ps -q --filter label=com.docker.compose.project=parkio) | sort -rn | head -5
```

A container that is missing is started by hand with `docker start <name>`, in this order, each group after the one before
it is healthy:

1. `parkio-postgres-*` (ten), `parkio-redis`, `parkio-minio`, `parkio-kafka`
2. `parkio-clamav`
3. `parkio-<service>-1` (ten, among them the gateway)
4. `parkio-web`, `parkio-caddy`
5. `parkio-prometheus`, `parkio-alertmanager`, `parkio-blackbox-exporter`, `parkio-node-exporter`, `parkio-kafka-exporter`

`docker start` uses the container as it is. Do not run `up` here: it could replace containers when a setting has changed.

**The waiting list answers 503:** look at `parkio-postgres-gateway`. The gateway runs without that database and looks for it
every 30 seconds.

**4. From outside.**

```bash
for u in https://app.parkio.dev/ https://api.parkio.dev/actuator/health https://media.parkio.dev/; do
  curl -s -o /dev/null --max-time 15 -w "%{http_code} $u\n" "$u"
done      # 200, 200, 403
```

Then open the app with an account and look at the map. When every signed-in request answers 503 although all containers
are healthy, and that lasts longer than a minute, the gateway still uses old addresses of its neighbours:
`docker restart parkio-gateway-service-1` (another minute or two without the API).

**5. The queues.** The four queries of [step 4 before the restart](#before) answer as they did there, and `q 'up == 0'` prints
nothing.

**6. End the silence** when `am alert query --silenced` shows none of its alerts any more, or let it run out:

```bash
am silence expire <id>     # the id from: am silence query
```

**7. The next backup.** It starts at 03:30 UTC. Later in the morning repeat the check of [step 1](#before): the stamp is new.
When the machine was off at 03:30 UTC, run the backup by hand ([backup-runbook.md](backup-runbook.md)).

## When the machine does not come back

After 10 minutes without an answer, in the Google Cloud console (not tried yet):

1. Is the instance running? If it is stopped, start it.
2. Its serial console shows where the start stopped. An older kernel can be chosen only there.
3. **Do not go back to a disk snapshot.** A failed start is not a reason for it: a snapshot brings back the data of people
   who have deleted their account. The rule and its one exception:
   [Disk snapshot restore](disaster-recovery-runbook.md#disk-snapshot-restore--blocked-by-default).

## What is lost

- Requests that were running at the stop fail. They can be repeated.
- E-mails that auth-service had not handed over 30 seconds after the stop. The person asks again after 5 minutes.
- Nothing that was saved: databases, photos, events and sign-ins are on the disk.

## Record

| Date (UTC) | Reason | API away | Notes |
|---|---|---|---|
| 2026-12-24, 17:38 | kernel 7.0.0-1021-gcp and 32 waiting packages; in the evening, because the owner asked for it | 9 min 30 s | Counted from 17:38:58, when the services began to stop. The website was back after 1 min 15 s, the gateway after 7 min, the sign-in after 9 min 10 s, the car parks last. Ten services started beside each other on two processors: each needed between 4 min 46 s and 7 min 40 s, none had to start twice. Kafka said `unhealthy` until 17:49, when every address was back already: while the processors were busy, its check did not finish within its 10 seconds |
