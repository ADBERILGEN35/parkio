package com.parkio.parking.application;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.port.MunicipalDataSourceRepository;
import com.parkio.parking.application.port.MunicipalFacilityRepository;
import com.parkio.parking.application.port.MunicipalSourceLinkRepository;
import com.parkio.parking.application.port.MunicipalSourceSyncRunRepository;
import com.parkio.parking.application.port.OsmImportSupportRepository;
import com.parkio.parking.externalsource.MunicipalSyncResult;
import com.parkio.parking.externalsource.MunicipalSyncRunStatus;
import com.parkio.parking.externalsource.izelman.IzelmanCsvReader;
import com.parkio.parking.externalsource.izelman.IzelmanFacilityMapper;
import com.parkio.parking.externalsource.izelman.IzelmanRoadsideMapper;
import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import com.parkio.parking.externalsource.izelman.IzelmanTariffMapper;
import com.parkio.parking.externalsource.izelman.SourceAgeClassification;
import com.parkio.parking.externalsource.izelman.SourceAgeClassifier;
import com.parkio.parking.infrastructure.config.IzelmanProperties;
import com.parkio.parking.infrastructure.persistence.IzelmanImportRepositoryAdapter;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class IzelmanImportApplicationService {
    private final IzelmanProperties properties;
    private final MunicipalDataSourceRepository sources;
    private final MunicipalFacilityRepository facilities;
    private final MunicipalSourceLinkRepository links;
    private final MunicipalSourceSyncRunRepository runs;
    private final OsmImportSupportRepository support;
    private final IzelmanImportRepositoryAdapter repository;
    private final IzelmanCsvReader reader;
    private final IzelmanFacilityMapper facilityMapper;
    private final IzelmanRoadsideMapper roadsideMapper;
    private final IzelmanTariffMapper tariffMapper;
    private final ObjectMapper json;
    private final JdbcClient jdbc;
    private final Clock clock;
    private final TransactionTemplate transactions;

    public IzelmanImportApplicationService(
            IzelmanProperties properties, MunicipalDataSourceRepository sources,
            MunicipalFacilityRepository facilities, MunicipalSourceLinkRepository links,
            MunicipalSourceSyncRunRepository runs, OsmImportSupportRepository support,
            IzelmanImportRepositoryAdapter repository, IzelmanCsvReader reader,
            IzelmanFacilityMapper facilityMapper, IzelmanRoadsideMapper roadsideMapper,
            IzelmanTariffMapper tariffMapper, ObjectMapper json, JdbcClient jdbc, Clock clock,
            PlatformTransactionManager transactionManager) {
        this.properties = properties;
        this.sources = sources;
        this.facilities = facilities;
        this.links = links;
        this.runs = runs;
        this.support = support;
        this.repository = repository;
        this.reader = reader;
        this.facilityMapper = facilityMapper;
        this.roadsideMapper = roadsideMapper;
        this.tariffMapper = tariffMapper;
        this.json = json;
        this.jdbc = jdbc;
        this.clock = clock;
        this.transactions = new TransactionTemplate(transactionManager);
        this.transactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    }

    public IzelmanImportResult importConfigured(String sourceKey, boolean dryRun) {
        if (properties.getAllowedInputDir() == null || properties.getAllowedInputDir().isBlank()) {
            throw new IllegalArgumentException("parkio.municipal.izelman.allowed-input-dir is required");
        }
        return importPath(sourceKey,
                Path.of(properties.getAllowedInputDir()).resolve(fileName(sourceKey)), dryRun);
    }

    /**
     * Runs without a transaction of its own: the run row commits when it starts, each row is written in its own
     * transaction, and the reconcile and the run's end follow in short transactions. A row the database refuses
     * rolls back alone and is counted as rejected; in one import-wide transaction it would abort every later
     * statement and take the run row with it.
     */
    public IzelmanImportResult importPath(String sourceKey, Path input, boolean dryRun) {
        validateEnabled(sourceKey);
        Path path = input.toAbsolutePath().normalize();
        validatePath(path);
        Instant now = clock.instant();
        var source = sources.requireBySourceKey(sourceKey);
        Optional<UUID> runId = runs.tryStart(source.id(), UUID.randomUUID().toString(), now);
        String type = dataType(sourceKey);
        if (runId.isEmpty()) return result(MunicipalSyncRunStatus.SKIPPED, sourceKey, type, dryRun,
                0, 0, 0, 0, 0, 0, 0, SourceAgeClassification.UNKNOWN, "concurrent_run");
        try {
            byte[] bytes = Files.readAllBytes(path);
            if (bytes.length > properties.getMaxInputBytes()) throw new IllegalArgumentException("input exceeds max size");
            var csv = reader.read(bytes);
            Instant contentAt = IzelmanSourceKeys.CONTENT_DATES.get(sourceKey);
            SourceAgeClassification age = SourceAgeClassifier.classify(contentAt, now,
                    properties.getAgingAfterDays(), properties.getHistoricalAfterDays());
            int accepted = 0, rejected = 0, inserted = 0, updated = 0, unchanged = 0;
            int plansAccepted = 0, bandsAccepted = 0, assignmentsAccepted = 0;
            int trueDuplicates = 0, textualFallbacks = 0;
            Set<String> seen = new HashSet<>();
            Map<String, String> seenTariffHashes = new LinkedHashMap<>();
            boolean unreadableCoordinate = false;
            Map<String, Integer> rejectReasons = new LinkedHashMap<>();
            IzelmanIdentityCarryOver carryOver = "FACILITY".equals(type)
                    ? identityCarryOver(source.id(), sourceKey, csv.rows()) : null;
            for (Map<String, String> row : csv.rows()) {
                boolean writing = false;
                try {
                    IzelmanImportRepositoryAdapter.UpsertOutcome outcome = null;
                    if ("FACILITY".equals(type)) {
                        var mapped = carryOver.carryOver(facilityMapper.map(sourceKey, row));
                        if (!seen.add(mapped.externalId())) { rejected++; rejectReasons.merge("duplicate", 1, Integer::sum); continue; }
                        if (!dryRun) {
                            writing = true;
                            outcome = transactions.execute(status -> {
                                var upsert = facilities.upsert(source.id(), mapped, now);
                                links.upsert(upsert.id(), source.id(), mapped, now);
                                jdbc.sql("UPDATE municipal_parking_facilities SET primary_source_key=:key WHERE id=:id")
                                        .param("key", sourceKey).param("id", upsert.id()).update();
                                return upsert.inserted() ? IzelmanImportRepositoryAdapter.UpsertOutcome.INSERTED
                                        : upsert.changed() ? IzelmanImportRepositoryAdapter.UpsertOutcome.UPDATED
                                        : IzelmanImportRepositoryAdapter.UpsertOutcome.UNCHANGED;
                            });
                        }
                        accepted++;
                    } else if ("ROADSIDE".equals(type)) {
                        var mapped = roadsideMapper.map(row);
                        unreadableCoordinate |= roadsideMapper.hasUnreadableCoordinate(row);
                        if (!seen.add(mapped.externalId())) { rejected++; rejectReasons.merge("duplicate", 1, Integer::sum); continue; }
                        if (!dryRun) {
                            writing = true;
                            outcome = transactions.execute(status -> {
                                try {
                                    return repository.upsertRoadside(
                                            source.id(), mapped, contentAt, age, now,
                                            properties.isRoadsidePublicationEnabled());
                                } catch (RuntimeException ex) {
                                    throw ex;
                                } catch (Exception ex) {
                                    throw new IllegalStateException(ex.getMessage(), ex);
                                }
                            });
                        }
                        accepted++;
                    } else {
                        var mapped = tariffMapper.map(row, contentAt, now);
                        String externalId = mapped.externalId();
                        textualFallbacks += tariffMapper.countTextualFallbackCells(row);
                        String priorHash = seenTariffHashes.get(externalId);
                        if (priorHash != null) {
                            if (priorHash.equals(mapped.rawRecordHash())) {
                                trueDuplicates++;
                                rejected++;
                                rejectReasons.merge("true_duplicate_source_row", 1, Integer::sum);
                            } else {
                                rejected++;
                                rejectReasons.merge("conflicting_plan_identity", 1, Integer::sum);
                            }
                            continue;
                        }
                        seenTariffHashes.put(externalId, mapped.rawRecordHash());
                        seen.add(externalId);
                        if (mapped.bands().isEmpty()) {
                            rejected++;
                            rejectReasons.merge("invalid_row", 1, Integer::sum);
                            continue;
                        }
                        if (!dryRun) {
                            writing = true;
                            outcome = transactions.execute(status ->
                                    repository.upsertTariff(source.id(), mapped, contentAt, age, now));
                        }
                        accepted++;
                        plansAccepted++;
                        bandsAccepted += mapped.bands().size();
                    }
                    if (outcome == IzelmanImportRepositoryAdapter.UpsertOutcome.INSERTED) inserted++;
                    else if (outcome == IzelmanImportRepositoryAdapter.UpsertOutcome.UPDATED) updated++;
                    else if (outcome != null) unchanged++;
                } catch (RuntimeException ex) {
                    rejected++;
                    rejectReasons.merge(writing ? "write_failed" : "invalid_record", 1, Integer::sum);
                }
            }
            int deactivated = 0;
            // A row that cannot be read may be a car park the file still lists, so such a file removes nothing.
            // A street with an unreadable coordinate is accepted without its place, under another external id.
            boolean unreadableRows = unreadableCoordinate || rejectReasons.containsKey("invalid_record");
            if (!dryRun && source.completeSnapshot() && accepted > 0 && !unreadableRows) {
                Integer removed = transactions.execute(status -> {
                    if (!runs.isRunning(runId.get())) return null;
                    if ("FACILITY".equals(type)) return support.deactivateMissing(source.id(), seen, now);
                    if ("ROADSIDE".equals(type)) return repository.deactivateMissingRoadside(source.id(), seen, now);
                    return 0;
                });
                if (removed == null) {
                    return result(MunicipalSyncRunStatus.FAILED, sourceKey, type, dryRun,
                            csv.rows().size(), accepted, rejected, inserted, updated, unchanged, 0,
                            age, "ownership_lost");
                }
                deactivated = removed;
            }
            Map<String, Object> reportMap = new LinkedHashMap<>();
            reportMap.put("rejectReasons", rejectReasons);
            reportMap.put("completeSnapshot", source.completeSnapshot());
            if (unreadableRows) {
                reportMap.put("removalSkipped", "unreadable_rows");
            }
            reportMap.put("occupancyWritten", false);
            reportMap.put("autoMatch", false);
            reportMap.put("plansAccepted", plansAccepted);
            reportMap.put("bandsAccepted", bandsAccepted);
            reportMap.put("assignmentsAccepted", assignmentsAccepted);
            reportMap.put("trueDuplicates", trueDuplicates);
            reportMap.put("textualFallbacks", textualFallbacks);
            String report = json.writeValueAsString(reportMap);
            String sha = IzelmanCsvReader.sha256(bytes);
            MunicipalSyncResult sync = new MunicipalSyncResult(MunicipalSyncRunStatus.SUCCESS,
                    csv.rows().size(), accepted, rejected, inserted, updated, unchanged, 0, null, null);
            Boolean completed = transactions.execute(status -> {
                if (!runs.complete(runId.get(), clock.instant(), sync, null, sha)) return false;
                if (!dryRun) sources.markSuccessful(source.id(), clock.instant());
                repository.saveRun(runId.get(), source.id(), type, path.getFileName().toString(), sha,
                        csv.encoding(), csv.delimiter(), csv.schemaFingerprint(), contentAt, age, dryRun, report,
                        clock.instant());
                return true;
            });
            if (!Boolean.TRUE.equals(completed)) {
                return result(MunicipalSyncRunStatus.FAILED, sourceKey, type, dryRun,
                        csv.rows().size(), accepted, rejected, inserted, updated, unchanged, deactivated,
                        age, "ownership_lost");
            }
            return new IzelmanImportResult(MunicipalSyncRunStatus.SUCCESS, sourceKey, type, dryRun, csv.rows().size(),
                    accepted, rejected, inserted, updated, unchanged, deactivated, age, null,
                    plansAccepted, bandsAccepted, assignmentsAccepted, trueDuplicates, textualFallbacks);
        } catch (Exception ex) {
            MunicipalSyncResult failed = new MunicipalSyncResult(MunicipalSyncRunStatus.FAILED,
                    0, 0, 0, 0, 0, 0, 0, "import", truncate(ex.getClass().getSimpleName() + ": " + ex.getMessage()));
            runs.complete(runId.get(), clock.instant(), failed, null, null);
            return result(MunicipalSyncRunStatus.FAILED, sourceKey, type, dryRun,
                    0, 0, 0, 0, 0, 0, 0, SourceAgeClassification.UNKNOWN,
                    truncate(ex.getClass().getSimpleName()));
        }
    }

    private void validateEnabled(String key) {
        if (!properties.isEnabled()) throw new IllegalStateException("İZELMAN import is disabled");
        if (!IzelmanSourceKeys.ALL.contains(key)) throw new IllegalArgumentException("unsupported İZELMAN source key");
        boolean enabled = IzelmanSourceKeys.ROADSIDE.equals(key) ? properties.isRoadsideImportEnabled()
                : IzelmanSourceKeys.TARIFFS.equals(key) ? properties.isTariffImportEnabled()
                : properties.isFacilityImportEnabled();
        if (!enabled) throw new IllegalStateException("İZELMAN data-type import is disabled");
        if (properties.isAutoMatchEnabled()) throw new IllegalStateException("İZELMAN auto-match must remain disabled");
    }

    private void validatePath(Path path) {
        if (!Files.isRegularFile(path) || !path.getFileName().toString().toLowerCase().endsWith(".csv"))
            throw new IllegalArgumentException("İZELMAN CSV input file not found");
        Path allowed = Path.of(properties.getAllowedInputDir()).toAbsolutePath().normalize();
        if (!path.startsWith(allowed)) throw new IllegalArgumentException("İZELMAN input path outside allowed directory");
    }

    /**
     * The dataset's active facilities and the ids this file's rows hash to, so that a row whose name or
     * coordinate was corrected keeps its facility (see {@link IzelmanIdentityCarryOver}).
     */
    private IzelmanIdentityCarryOver identityCarryOver(UUID sourceId, String sourceKey, List<Map<String, String>> rows) {
        Set<String> incoming = new HashSet<>();
        for (Map<String, String> row : rows) {
            try {
                incoming.add(facilityMapper.map(sourceKey, row).externalId());
            } catch (RuntimeException invalid) {
                // Counted as rejected in the import loop.
            }
        }
        List<IzelmanIdentityCarryOver.Listed> active = jdbc.sql("""
                        SELECT l.external_id, f.display_name, f.latitude, f.longitude
                        FROM municipal_facility_source_links l
                        JOIN municipal_parking_facilities f ON f.id = l.facility_id
                        WHERE l.source_id = :sourceId AND l.active
                          AND f.latitude IS NOT NULL AND f.longitude IS NOT NULL
                        """)
                .param("sourceId", sourceId)
                .query((rs, n) -> new IzelmanIdentityCarryOver.Listed(rs.getString("external_id"),
                        rs.getString("display_name"), rs.getDouble("latitude"), rs.getDouble("longitude")))
                .list();
        return new IzelmanIdentityCarryOver(active, incoming);
    }

    private static String dataType(String key) {
        return IzelmanSourceKeys.ROADSIDE.equals(key) ? "ROADSIDE"
                : IzelmanSourceKeys.TARIFFS.equals(key) ? "TARIFF" : "FACILITY";
    }
    private static String fileName(String key) { return key + ".csv"; }
    private static String truncate(String value) { return value == null || value.length() <= 1024 ? value : value.substring(0, 1024); }
    private static IzelmanImportResult result(MunicipalSyncRunStatus status, String key, String type, boolean dry,
            int read, int accepted, int rejected, int inserted, int updated, int unchanged, int deactivated,
            SourceAgeClassification age, String error) {
        return new IzelmanImportResult(status, key, type, dry, read, accepted, rejected,
                inserted, updated, unchanged, deactivated, age, error);
    }
}
