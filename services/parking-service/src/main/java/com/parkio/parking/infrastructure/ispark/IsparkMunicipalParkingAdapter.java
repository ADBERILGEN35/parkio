package com.parkio.parking.infrastructure.ispark;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.externalsource.MunicipalParkingSourceAdapter;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.NormalizedMunicipalOccupancy;
import com.parkio.parking.externalsource.provider.ParkingDataProviderId;
import com.parkio.parking.externalsource.provider.ProviderCapability;
import com.parkio.parking.externalsource.provider.ReconciliationMode;
import com.parkio.parking.externalsource.schema.SchemaFingerprint;
import com.parkio.parking.externalsource.validation.MunicipalRecordValidation;
import com.parkio.parking.infrastructure.client.IsparkParkingClient;
import com.parkio.parking.infrastructure.metrics.MunicipalRejectedRecordObserver;
import com.parkio.parking.infrastructure.metrics.MunicipalRejectedRecordObserver.Rejection;
import io.micrometer.core.instrument.MeterRegistry;
import java.io.IOException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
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
        SchemaFingerprint fingerprint = SchemaFingerprint.fromArray(payload);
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

    /** The valid records, the first one of each parkID, and why the others were left out. */
    private Accepted accept(JsonNode payload) {
        List<IsparkParkingRecordDto> records = new ArrayList<>();
        List<Rejection> rejections = new ArrayList<>();
        Set<Integer> seenParkIds = new HashSet<>();
        for (IsparkParkingRecordDto record : records(payload)) {
            if (record == null || record.parkID() == null) {
                rejections.add(new Rejection(null, validator.validate(record).errors()));
                continue;
            }
            String parkId = String.valueOf(record.parkID());
            if (!seenParkIds.add(record.parkID())) {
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

    private List<IsparkParkingRecordDto> records(JsonNode payload) {
        try {
            return objectMapper.readerForListOf(IsparkParkingRecordDto.class).readValue(payload);
        } catch (IOException ex) {
            throw new IllegalArgumentException("Invalid ISPARK payload", ex);
        }
    }
}
