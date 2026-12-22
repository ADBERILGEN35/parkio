package com.parkio.parking.infrastructure.anpark;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.parkio.parking.externalsource.MunicipalParkingSourceAdapter;
import com.parkio.parking.externalsource.RejectedMunicipalRecord;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.NormalizedMunicipalOccupancy;
import com.parkio.parking.externalsource.provider.ParkingDataProviderId;
import com.parkio.parking.externalsource.provider.ProviderCapability;
import com.parkio.parking.externalsource.provider.ReconciliationMode;
import com.parkio.parking.externalsource.schema.FeedRecords;
import com.parkio.parking.externalsource.schema.SchemaFingerprint;
import com.parkio.parking.infrastructure.client.AnparkParkingClient;
import com.parkio.parking.externalsource.validation.MunicipalRecordValidation;
import com.parkio.parking.infrastructure.metrics.MunicipalRejectedRecordObserver;
import com.parkio.parking.infrastructure.metrics.MunicipalRejectedRecordObserver.Rejection;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.springframework.stereotype.Component;

/**
 * Ankara / ANPARK inventory-only municipal adapter (PROVIDER-ANKARA-01).
 *
 * <p>Upstream has no trustworthy live occupancy. {@link #normalizeOccupancy} always returns empty.
 * Explicit {@code active=false} rows, also when the value is sent as text, are excluded from the
 * authoritative sync set so missing-set reconciliation soft-deactivates them without counting them as
 * validation rejects, also when another value of the row cannot be read. A feed in which every row is
 * inactive and one of them cannot be read is incomplete instead, and changes nothing. The records a run
 * rejects are named once per run, from {@link #normalizeOccupancy} ({@link MunicipalRejectedRecordObserver}).
 */
@Component
public class AnparkMunicipalParkingAdapter implements MunicipalParkingSourceAdapter {
    public static final String SOURCE_KEY = "ankara-anpark-parks";
    private static final Set<String> REQUIRED = Set.of(
            "id", "name", "lat", "lng", "capacity", "type", "district", "address", "schedule", "active");
    static final String REJECTED_RECORDS_METRIC = "parkio.municipal.anpark.rejected_records";
    static final String REPEATED_ID = "id_repeated";

    private final AnparkParkingClient client;
    private final ObjectMapper objectMapper;
    private final AnparkRecordValidator validator;
    private final AnparkNormalizer normalizer;
    private final MunicipalRejectedRecordObserver rejectedRecords;

    public AnparkMunicipalParkingAdapter(
            AnparkParkingClient client,
            ObjectMapper objectMapper,
            AnparkRecordValidator validator,
            AnparkNormalizer normalizer,
            MeterRegistry registry) {
        this.client = client;
        this.objectMapper = objectMapper;
        this.validator = validator;
        this.normalizer = normalizer;
        this.rejectedRecords = new MunicipalRejectedRecordObserver(
                registry, SOURCE_KEY, REJECTED_RECORDS_METRIC, "id");
    }

    @Override
    public String sourceKey() {
        return SOURCE_KEY;
    }

    @Override
    public ParkingDataProviderId providerId() {
        return ParkingDataProviderId.ANPARK;
    }

    @Override
    public Set<ProviderCapability> capabilities() {
        return Set.of(ProviderCapability.FACILITY_INVENTORY);
    }

    @Override
    public ReconciliationMode reconciliationMode() {
        return ReconciliationMode.AUTHORITATIVE_FULL_SET;
    }

    @Override
    public JsonNode fetch() {
        return excludeInactive(client.fetch());
    }

    @Override
    public SchemaFingerprint validateContract(JsonNode payload) {
        SchemaFingerprint fingerprint = SchemaFingerprint.fromArray(payload, REQUIRED);
        if (!fingerprint.fields().containsAll(REQUIRED)) {
            throw new IllegalArgumentException("ANPARK contract missing required keys");
        }
        return fingerprint;
    }

    @Override
    public List<NormalizedMunicipalFacility> normalizeFacilities(JsonNode payload, Instant fetchedAt) {
        List<NormalizedMunicipalFacility> result = new ArrayList<>();
        for (AnparkParkingRecordDto record : accept(payload).records()) {
            result.add(normalizer.facility(record));
        }
        return result;
    }

    /** The records this payload rejects, by id and reasons, for the sync run's stable-rejected-set check. */
    @Override
    public List<RejectedMunicipalRecord> rejectedRecords(JsonNode payload) {
        return accept(payload).rejections().stream()
                .map(rejection -> new RejectedMunicipalRecord(rejection.id(), rejection.reasons()))
                .toList();
    }

    /**
     * The valid active records, the first one of each id, and why the others were rejected. An inactive record
     * is neither: {@link #fetch} already dropped them, except from a feed in which every record is inactive.
     */
    private Accepted accept(JsonNode payload) {
        List<AnparkParkingRecordDto> records = new ArrayList<>();
        List<Rejection> rejections = new ArrayList<>();
        Set<String> seenIds = new HashSet<>();
        for (FeedRecords.Element<AnparkParkingRecordDto> element : elements(withoutInactive(payload))) {
            AnparkParkingRecordDto record = element.record();
            if (element.unreadable() && element.unreadableId() != null) {
                // The record still names its car park: it is rejected under that id, so the car park stays.
                String externalId = element.unreadableId();
                rejections.add(new Rejection(externalId,
                        List.of(seenIds.add(externalId) ? FeedRecords.RECORD_UNREADABLE : REPEATED_ID)));
                continue;
            }
            if (record == null || record.id() == null || record.id().isBlank()) {
                rejections.add(new Rejection(null, element.unreadable()
                        ? List.of(FeedRecords.RECORD_UNREADABLE) : validator.validate(record).errors()));
                continue;
            }
            String externalId = record.id().trim();
            if (!seenIds.add(externalId)) {
                rejections.add(new Rejection(externalId, List.of(REPEATED_ID)));
                continue;
            }
            MunicipalRecordValidation validation = validator.validate(record);
            if (validation.valid()) {
                records.add(record);
            } else {
                rejections.add(new Rejection(externalId, validation.errors()));
            }
        }
        return new Accepted(records, rejections);
    }

    private record Accepted(List<AnparkParkingRecordDto> records, List<Rejection> rejections) {}

    @Override
    public int countAuthoritativeValidUniqueFacilityExternalIds(JsonNode payload) {
        // For ANPARK we must consider upstream rows that are structurally valid even when
        // record.active=false. Those rows intentionally imply an empty upstream active set.
        Set<String> seenValidIds = new HashSet<>();
        for (AnparkParkingRecordDto record : records(payload)) {
            if (record == null || record.id() == null || record.id().isBlank()) {
                continue;
            }
            if (validator.validate(record).valid()) {
                seenValidIds.add(record.id().trim());
            }
        }
        return seenValidIds.size();
    }

    @Override
    public List<NormalizedMunicipalOccupancy> normalizeOccupancy(JsonNode payload, Instant fetchedAt) {
        // A run calls this once (and normalizeFacilities twice), so the rejected records are named here.
        rejectedRecords.observe(accept(payload).rejections());
        // Inventory-only: never invent occupancy from capacity.
        return List.of();
    }

    /**
     * Drop explicit {@code active=false} rows from the sync payload so they are treated as absent
     * for authoritative missing-set soft-deactivation, without inflating reject counts.
     */
    JsonNode excludeInactive(JsonNode payload) {
        if (payload == null || !payload.isArray()) {
            return payload;
        }
        JsonNode filtered = withoutInactive(payload);
        // If filtering would remove the entire feed, preserve the original so that reconciliation
        // can still distinguish "all valid but all inactive" from literal empty/unusable feeds.
        if (!payload.isEmpty() && filtered.isEmpty()) {
            return payload;
        }
        return filtered;
    }

    private JsonNode withoutInactive(JsonNode payload) {
        if (payload == null || !payload.isArray()) {
            return payload;
        }
        ArrayNode filtered = objectMapper.createArrayNode();
        for (JsonNode node : payload) {
            if (!isInactive(node)) {
                filtered.add(node);
            }
        }
        return filtered;
    }

    /**
     * Whether the feed marks this record inactive. {@code active} is bound on its own, so it means the same
     * as in a readable record ({@code "false"} as text included) also when another value of the record cannot
     * be read. Such a record would otherwise be rejected under its id, which keeps the car park.
     */
    private boolean isInactive(JsonNode node) {
        JsonNode active = node != null && node.isObject() ? node.get("active") : null;
        if (active == null) {
            return false;
        }
        ArrayNode activeOnly = objectMapper.createArrayNode();
        activeOnly.addObject().set("active", active);
        AnparkParkingRecordDto record = records(activeOnly).getFirst();
        return record != null && Boolean.FALSE.equals(record.active());
    }

    private List<AnparkParkingRecordDto> records(JsonNode payload) {
        return FeedRecords.bindEach(objectMapper, payload, AnparkParkingRecordDto.class);
    }

    private List<FeedRecords.Element<AnparkParkingRecordDto>> elements(JsonNode payload) {
        return FeedRecords.elements(objectMapper, payload, AnparkParkingRecordDto.class, "id",
                AnparkParkingRecordDto::id);
    }
}
