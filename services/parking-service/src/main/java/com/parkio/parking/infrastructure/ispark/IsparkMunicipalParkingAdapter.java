package com.parkio.parking.infrastructure.ispark;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.externalsource.MunicipalParkingSourceAdapter;
import com.parkio.parking.externalsource.RejectedMunicipalRecord;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.NormalizedMunicipalOccupancy;
import com.parkio.parking.externalsource.provider.ParkingDataProviderId;
import com.parkio.parking.externalsource.provider.ProviderCapability;
import com.parkio.parking.externalsource.provider.ReconciliationMode;
import com.parkio.parking.externalsource.schema.FeedRecords;
import com.parkio.parking.externalsource.schema.SchemaFingerprint;
import com.parkio.parking.externalsource.validation.MunicipalRecordValidation;
import com.parkio.parking.infrastructure.client.IsparkParkingClient;
import com.parkio.parking.infrastructure.metrics.MunicipalRejectedRecordObserver;
import com.parkio.parking.infrastructure.metrics.MunicipalRejectedRecordObserver.Rejection;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.time.ZonedDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.springframework.stereotype.Component;

@Component
public class IsparkMunicipalParkingAdapter implements MunicipalParkingSourceAdapter {
    public static final String SOURCE_KEY = "istanbul-ispark-parks";
    private static final Set<String> REQUIRED = Set.of(
            "parkID", "parkName", "lat", "lng", "capacity", "emptyCapacity");
    static final String REJECTED_RECORDS_METRIC = "parkio.municipal.ispark.rejected_records";
    static final String REPEATED_PARK_ID = "park_id_repeated";

    private final IsparkParkingClient client;
    private final ObjectMapper objectMapper;
    private final IsparkRecordValidator validator;
    private final IsparkNormalizer normalizer;
    private final MunicipalRejectedRecordObserver rejectedRecords;

    public IsparkMunicipalParkingAdapter(
            IsparkParkingClient client,
            ObjectMapper objectMapper,
            IsparkRecordValidator validator,
            IsparkNormalizer normalizer,
            MeterRegistry registry) {
        this.client = client;
        this.objectMapper = objectMapper;
        this.validator = validator;
        this.normalizer = normalizer;
        this.rejectedRecords = new MunicipalRejectedRecordObserver(
                registry, SOURCE_KEY, REJECTED_RECORDS_METRIC, "parkID");
    }

    @Override
    public String sourceKey() {
        return SOURCE_KEY;
    }

    @Override
    public ParkingDataProviderId providerId() {
        return ParkingDataProviderId.ISPARK;
    }

    @Override
    public Set<ProviderCapability> capabilities() {
        return Set.of(ProviderCapability.FACILITY_INVENTORY, ProviderCapability.LIVE_OCCUPANCY);
    }

    @Override
    public ReconciliationMode reconciliationMode() {
        return ReconciliationMode.AUTHORITATIVE_FULL_SET;
    }

    @Override
    public JsonNode fetch() {
        return client.fetch();
    }

    @Override
    public SchemaFingerprint validateContract(JsonNode payload) {
        SchemaFingerprint fingerprint = SchemaFingerprint.fromArray(payload, REQUIRED);
        if (!fingerprint.fields().containsAll(REQUIRED)) {
            throw new IllegalArgumentException("ISPARK contract missing required keys");
        }
        return fingerprint;
    }

    @Override
    public List<NormalizedMunicipalFacility> normalizeFacilities(JsonNode payload, Instant fetchedAt) {
        List<NormalizedMunicipalFacility> result = new ArrayList<>();
        for (IsparkParkingRecordDto record : accept(payload).records()) {
            result.add(normalizer.facility(record));
        }
        return result;
    }

    /**
     * Normalizes one sync run's occupancy and names the records the run rejected. They are named here
     * because a run normalizes its occupancy once and its facilities twice (once more to count the valid ones).
     */
    @Override
    public List<NormalizedMunicipalOccupancy> normalizeOccupancy(JsonNode payload, Instant fetchedAt) {
        Accepted accepted = accept(payload);
        List<NormalizedMunicipalOccupancy> result = new ArrayList<>();
        for (IsparkParkingRecordDto record : accepted.records()) {
            result.add(normalizer.occupancy(record, fetchedAt));
        }
        rejectedRecords.observe(accepted.rejections());
        return result;
    }

    /**
     * api.ibb.gov.tr refuses the production host's address 15:00-17:00 and 22:00-06:00 UTC (#523): the same
     * windows as the {@code parkio:municipal_source:ispark_known_access_window} recording rule, which holds
     * back the critical alerts meanwhile.
     */
    @Override
    public Optional<Instant> knownRefusalWindowEnd(Instant now) {
        return accessWindowEnd(now);
    }

    static Optional<Instant> accessWindowEnd(Instant now) {
        ZonedDateTime utc = now.atZone(ZoneOffset.UTC);
        LocalDate day = utc.toLocalDate();
        int hour = utc.getHour();
        if (hour >= 15 && hour < 17) {
            return Optional.of(day.atTime(17, 0).toInstant(ZoneOffset.UTC));
        }
        if (hour >= 22) {
            return Optional.of(day.plusDays(1).atTime(6, 0).toInstant(ZoneOffset.UTC));
        }
        if (hour < 6) {
            return Optional.of(day.atTime(6, 0).toInstant(ZoneOffset.UTC));
        }
        return Optional.empty();
    }

    /** The records this payload rejects, by id and reasons, for the sync run's stable-rejected-set check. */
    @Override
    public List<RejectedMunicipalRecord> rejectedRecords(JsonNode payload) {
        return accept(payload).rejections().stream()
                .map(rejection -> new RejectedMunicipalRecord(rejection.id(), rejection.reasons()))
                .toList();
    }

    /** The valid records, the first one of each parkID, and why the others were left out. */
    private Accepted accept(JsonNode payload) {
        List<IsparkParkingRecordDto> records = new ArrayList<>();
        List<Rejection> rejections = new ArrayList<>();
        Set<String> seenParkIds = new HashSet<>();
        for (FeedRecords.Element<IsparkParkingRecordDto> element : elements(payload)) {
            IsparkParkingRecordDto record = element.record();
            if (element.unreadable() && element.unreadableId() != null) {
                // The record still names its car park: it is rejected under that parkID, so the car park stays.
                String parkId = element.unreadableId();
                rejections.add(new Rejection(parkId,
                        List.of(seenParkIds.add(parkId) ? FeedRecords.RECORD_UNREADABLE : REPEATED_PARK_ID)));
                continue;
            }
            if (record == null || record.parkID() == null) {
                rejections.add(new Rejection(null, element.unreadable()
                        ? List.of(FeedRecords.RECORD_UNREADABLE) : validator.validate(record).errors()));
                continue;
            }
            String parkId = String.valueOf(record.parkID());
            if (!seenParkIds.add(parkId)) {
                // The first record of a parkID is the one that counts, valid or not; a repeat is rejected.
                rejections.add(new Rejection(parkId, List.of(REPEATED_PARK_ID)));
                continue;
            }
            MunicipalRecordValidation validation = validator.validate(record);
            if (validation.valid()) {
                records.add(record);
            } else {
                rejections.add(new Rejection(parkId, validation.errors()));
            }
        }
        return new Accepted(records, rejections);
    }

    private record Accepted(List<IsparkParkingRecordDto> records, List<Rejection> rejections) {}

    private List<FeedRecords.Element<IsparkParkingRecordDto>> elements(JsonNode payload) {
        return FeedRecords.elements(objectMapper, payload, IsparkParkingRecordDto.class, "parkID",
                record -> record.parkID() == null ? null : String.valueOf(record.parkID()));
    }
}
