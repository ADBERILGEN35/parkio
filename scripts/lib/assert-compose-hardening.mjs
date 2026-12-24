#!/usr/bin/env node
// CL-F29.3 container hardening guard. Reads a rendered Compose model
// (`docker compose config --format json`) and requires every service to run with
// no-new-privileges and cap_drop ALL, to add back only the capabilities recorded for it, and
// to mount the Docker socket or share the host PID namespace only where the inventory
// (docs/operations/container-hardening-inventory.md) documents an exception, and to run with a
// read-only root filesystem unless the inventory records why not (B8). Its tmpfs mounts must be
// exactly the recorded ones, each with a size and without exec. Privileged containers are
// refused outright. It also checks the settings of the Kafka broker that evaluateKafkaBroker names.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Root entrypoints that prepare their data directory and then drop to the service user.
const POSTGRES_CAPS = ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID'];

/** Capabilities a service may add back after cap_drop ALL, with the reason in the inventory. */
export const ALLOWED_CAP_ADD = {
  postgres: POSTGRES_CAPS,
  redis: ['DAC_OVERRIDE'],
  clamav: ['CHOWN', 'DAC_OVERRIDE', 'FOWNER', 'SETGID', 'SETUID'],
  web: ['CHOWN', 'NET_BIND_SERVICE', 'SETGID', 'SETUID'],
  caddy: ['NET_BIND_SERVICE'],
};

/** Services allowed to mount the Docker socket; see the inventory for why. */
export const DOCKER_SOCKET_EXCEPTIONS = new Set(['promtail']);

/** Services allowed to share the host PID namespace; see the inventory for why. */
export const HOST_PID_EXCEPTIONS = new Set(['node-exporter']);

/**
 * Civo Option C non-root `user:` values (U18). Required only for the Civo production model
 * (`docker-compose.civo-nonroot.yml` via parkio-prod-compose.sh). invite-production and
 * hosted-beta without that overlay stay root-start for these services.
 */
export const CIVO_NONROOT_USERS = {
  'postgres-auth': '70:70',
  'postgres-gateway': '70:70',
  'postgres-user': '70:70',
  'postgres-media': '70:70',
  'postgres-gamification': '70:70',
  'postgres-notification': '70:70',
  'postgres-moderation': '70:70',
  'postgres-analytics': '70:70',
  'postgres-ai-validation': '70:70',
  'postgres-parking': '999:999',
  redis: '999:1000',
  minio: '10001:10001',
  'minio-setup': '10001:10001',
  'blackbox-exporter': '65534:65534',
};

/**
 * Services allowed a writable root filesystem; see the inventory for why (B8). None since B8b: web
 * runs read-only too, with a tmpfs over /etc/nginx/conf.d. That needs an image that renders the
 * directory at start (B9, #198), and scripts/lib/web_conf_d_guard.py refuses an older one at deploy.
 */
export const WRITABLE_ROOT_EXCEPTIONS = new Set();

// tmpfs mounts of the read-only roots (B8), exactly as the Compose files declare them. Each has a
// size, because tmpfs pages count against the container's memory limit, and keeps Docker's
// noexec default. The inventory gives the reason and the measured use of each mount.
const JVM_TMPFS = ['/tmp:size=128m'];
const POSTGRES_TMPFS = ['/tmp:size=16m', '/var/run/postgresql:size=1m'];

/** Recorded tmpfs mounts by service; *-service and postgres-* use the shared lists above. */
export const TMPFS_MOUNTS = {
  'media-service': [],
  redis: ['/tmp:size=8m'],
  kafka: ['/etc/kafka:size=8m,mode=1777', '/tmp:size=16m', '/var/log/kafka:size=32m,mode=1777'],
  minio: ['/tmp:size=16m'],
  'minio-setup': ['/tmp:size=8m'],
  alertmanager: ['/tmp:size=8m'],
  loki: ['/tmp:size=16m'],
  tempo: ['/tmp:size=16m'],
  grafana: ['/tmp:size=32m'],
  caddy: ['/tmp:size=8m'],
  web: ['/etc/nginx/conf.d:size=1m,mode=755', '/run:size=1m,mode=755', '/tmp:size=8m', '/var/cache/nginx:size=8m,mode=755'],
  clamav: ['/run/clamav:size=1m', '/run/lock:size=1m', '/tmp:size=128m', '/var/log/clamav:size=16m'],
};

/**
 * Anonymous volumes a service may mount (B8): disk-backed scratch space where a tmpfs would charge
 * the memory limit. Compose keeps them across container recreation; the inventory describes their
 * lifecycle.
 */
export const SCRATCH_VOLUMES = { 'media-service': ['/tmp'] };

export function expectedTmpfs(service) {
  if (Object.hasOwn(TMPFS_MOUNTS, service)) return TMPFS_MOUNTS[service];
  if (service.startsWith('postgres-')) return POSTGRES_TMPFS;
  if (service.endsWith('-service')) return JVM_TMPFS;
  return [];
}

function tmpfsFailures(name, service) {
  const failures = [];
  const raw = service.tmpfs ?? [];
  const entries = (Array.isArray(raw) ? raw : [raw]).map(String);
  // A long-form `type: tmpfs` volume mounts a tmpfs too. It cannot state noexec, so it is refused
  // and must be written with the short tmpfs key; it also counts against the recorded set.
  for (const volume of service.volumes ?? []) {
    if (typeof volume === 'object' && volume?.type === 'tmpfs') {
      const size = volume.tmpfs?.size;
      entries.push(size === undefined ? String(volume.target) : `${volume.target}:size=${size}`);
      failures.push(`${name}: tmpfs ${volume.target} is a long-form volume; declare it under tmpfs`);
    }
  }
  for (const entry of entries) {
    const separator = entry.indexOf(':');
    const target = separator < 0 ? entry : entry.slice(0, separator);
    const options = separator < 0 ? [] : entry.slice(separator + 1).split(',');
    if (!options.some((option) => /^size=\d+[kmg]?$/i.test(option))) {
      failures.push(`${name}: tmpfs ${target} has no size`);
    }
    if (options.includes('exec')) {
      failures.push(`${name}: tmpfs ${target} allows exec`);
    }
  }
  const actual = [...entries].sort();
  const expected = [...expectedTmpfs(name)].sort();
  if (actual.join(' ') !== expected.join(' ')) {
    failures.push(`${name}: tmpfs [${actual.join(' ')}] differs from the recorded [${expected.join(' ')}]`);
  }
  return failures;
}

function scratchVolumeFailures(name, service) {
  const anonymous = (service.volumes ?? [])
    .filter((volume) => typeof volume === 'object' && volume?.type === 'volume' && !volume.source)
    .map((volume) => volume.target)
    .sort();
  const expected = [...(SCRATCH_VOLUMES[name] ?? [])].sort();
  return anonymous.join(' ') === expected.join(' ')
    ? []
    : [`${name}: anonymous volumes [${anonymous.join(' ')}] differ from the recorded [${expected.join(' ')}]`];
}

function capabilityProfile(service) {
  return service.startsWith('postgres-') ? 'postgres' : service;
}

function upper(values) {
  return (values ?? []).map((value) => String(value).toUpperCase().replace(/^CAP_/, ''));
}

function mountsDockerSocket(volumes) {
  return (volumes ?? []).some((volume) => {
    const source = typeof volume === 'string' ? volume.split(':')[0] : volume?.source ?? '';
    return /(^|\/)docker\.sock$/.test(source);
  });
}

/** Returns the services checked and every rule a service breaks. */
export function evaluateHardening(config) {
  const failures = [];
  const services = Object.entries(config?.services ?? {});
  for (const [name, service] of services) {
    const securityOpt = (service.security_opt ?? []).map(String);
    if (!securityOpt.some((option) => /^no-new-privileges(?::true|=true)?$/.test(option))) {
      failures.push(`${name}: security_opt lacks no-new-privileges:true`);
    }
    if (!upper(service.cap_drop).includes('ALL')) {
      failures.push(`${name}: cap_drop must include ALL`);
    }
    const allowed = new Set(ALLOWED_CAP_ADD[capabilityProfile(name)] ?? []);
    for (const capability of upper(service.cap_add)) {
      if (!allowed.has(capability)) {
        failures.push(`${name}: cap_add ${capability} is not recorded for this service`);
      }
    }
    if (service.privileged === true) {
      failures.push(`${name}: privileged containers are not allowed`);
    }
    if (mountsDockerSocket(service.volumes) && !DOCKER_SOCKET_EXCEPTIONS.has(name)) {
      failures.push(`${name}: mounts the Docker socket`);
    }
    if (service.pid === 'host' && !HOST_PID_EXCEPTIONS.has(name)) {
      failures.push(`${name}: shares the host PID namespace`);
    }
    if (service.read_only !== true && !WRITABLE_ROOT_EXCEPTIONS.has(name)) {
      failures.push(`${name}: root filesystem is not read-only`);
    }
    failures.push(...tmpfsFailures(name, service));
    failures.push(...scratchVolumeFailures(name, service));
  }
  return { services: services.length, failures };
}

/** Largest heap of the Kafka health check's own JVM. The tool needs less than 64 MB. */
const KAFKA_CHECK_MAX_HEAP_MB = 128;

/**
 * The broker of every production model. Its health check starts a Kafka tool, a second JVM in the
 * broker's container. Without settings of its own that JVM takes the broker's heap size, and it moves
 * the broker's GC log away, because a JVM renames a log it finds at its start. The broker also holds
 * the only copy of a record, and the outbox counts a row as sent once the broker has answered, so
 * each batch goes to the disk before the answer.
 */
export function evaluateKafkaBroker(config) {
  const failures = [];
  const kafka = config?.services?.kafka;
  if (!kafka) return { failures };
  const check = [kafka.healthcheck?.test ?? []].flat().join(' ');
  if (/\bkafka-[a-z-]+/.test(check)) {
    const heap = /(?:^|\s)KAFKA_HEAP_OPTS=-Xmx(\d+)m\s/.exec(check);
    if (!heap || Number(heap[1]) > KAFKA_CHECK_MAX_HEAP_MB) {
      failures.push(
        `kafka: the health check needs a heap of its own of at most ${KAFKA_CHECK_MAX_HEAP_MB} MB (KAFKA_HEAP_OPTS=-Xmx64m)`,
      );
    }
    if (!/(?:^|\s)KAFKA_GC_LOG_OPTS=\s/.test(check)) {
      failures.push("kafka: the health check needs an empty KAFKA_GC_LOG_OPTS, or it moves the broker's GC log away");
    }
  }
  if (String(kafka.environment?.KAFKA_LOG_FLUSH_INTERVAL_MESSAGES) !== '1') {
    failures.push('kafka: KAFKA_LOG_FLUSH_INTERVAL_MESSAGES must be 1');
  }
  return { failures };
}

/**
 * Civo-model assertion (U18 Option C): the fourteen overlay services must run with exactly the
 * recorded `user:` values and no `cap_add`. Missing services, wrong users, or restored
 * capabilities fail closed so a later edit cannot silently return to root-start.
 */
export function evaluateCivoNonroot(config) {
  const failures = [];
  const services = config?.services ?? {};
  for (const [name, expectedUser] of Object.entries(CIVO_NONROOT_USERS)) {
    const service = services[name];
    if (!service) {
      failures.push(`${name}: missing from the Civo model (Option C user: ${expectedUser})`);
      continue;
    }
    const actualUser = service.user == null || service.user === '' ? '' : String(service.user);
    if (actualUser !== expectedUser) {
      failures.push(`${name}: user is ${actualUser || '(unset)'}, expected ${expectedUser}`);
    }
    const caps = upper(service.cap_add);
    if (caps.length > 0) {
      failures.push(`${name}: cap_add [${caps.join(' ')}] must be empty under Option C`);
    }
  }
  return { services: Object.keys(CIVO_NONROOT_USERS).length, failures };
}

function main(argv) {
  const labelIndex = argv.indexOf('--label');
  const label = labelIndex >= 0 ? argv[labelIndex + 1] : 'compose';
  const requireCivoNonroot = argv.includes('--require-civo-nonroot');
  const file = argv.find(
    (arg, index) => !arg.startsWith('--') && argv[index - 1] !== '--label',
  );
  const config = JSON.parse(readFileSync(file ?? 0, 'utf8'));
  const { services, failures } = evaluateHardening(config);
  failures.push(...evaluateKafkaBroker(config).failures);
  if (requireCivoNonroot) {
    failures.push(...evaluateCivoNonroot(config).failures);
  }
  if (failures.length > 0) {
    failures.forEach((failure) => process.stderr.write(`FAIL [${label}] ${failure}\n`));
    process.stderr.write(`compose_hardening_failed[${label}]=${failures.length}\n`);
    process.exit(1);
  }
  process.stdout.write(`compose_hardening[${label}]=PASS services=${services}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2));
}
