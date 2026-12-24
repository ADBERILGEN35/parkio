# Database Migration Governance

Never edit an applied Flyway migration: every change is a new one, and forward only. The newest one of a service has
the highest number in `services/<service>/src/main/resources/db/migration` (parking-service: V64 in December 2026).

Expand/contract: nullable columns first; destructive changes require PRR.

Tests: Testcontainers upgrade path. Monotonicity: OperationalReadinessGovernanceTest.

Managed PostgreSQL: `parkio_parking` begins at V2 behind an explicit Flyway baseline — the migration role may not run `CREATE EXTENSION`. See [managed-parking-flyway-baseline.md](managed-parking-flyway-baseline.md).
