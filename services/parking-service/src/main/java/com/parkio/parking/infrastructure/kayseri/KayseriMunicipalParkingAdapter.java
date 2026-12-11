package com.parkio.parking.infrastructure.kayseri;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.externalsource.MunicipalParkingSourceAdapter;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.NormalizedMunicipalOccupancy;
import com.parkio.parking.externalsource.provider.ParkingDataProviderId;
import com.parkio.parking.externalsource.provider.ProviderCapability;
import com.parkio.parking.externalsource.provider.ReconciliationMode;
import com.parkio.parking.externalsource.schema.FeedRecords;
import com.parkio.parking.externalsource.schema.SchemaFingerprint;
import com.parkio.parking.infrastructure.client.KayseriParkingClient;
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
 * Kayseri Büyükşehir Belediyesi / Otoparklar inventory-only adapter (PROVIDER-KAYSERI-01).
 *
 * <p>One GeoJSON feature → one canonical facility keyed by stable {@code CBNO}. No live occupancy.
 * Reconciliation is {@link ReconciliationMode#UPSERT_ONLY}: small GIS layer completeness is not
 * guaranteed as a full municipal inventory. The records a run rejects are named once per run, from
 * {@link #normalizeOccupancy} ({@link MunicipalRejectedRecordObserver}).
 */
@Component
public class KayseriMunicipalParkingAdapter implements MunicipalParkingSourceAdapter {
    public static final String SOURCE_KEY = "kayseri-bb-otoparklar";
    static final String REJECTED_RECORDS_METRIC = "parkio.municipal.kayseri.rejected_records";
    static final String REPEATED_ID = "id_repeated";

    private final KayseriParkingClient client;
    private final ObjectMapper objectMapper;
    private final KayseriRecordValidator validator;
    private final KayseriNormalizer normalizer;
    private final MunicipalRejectedRecordObserver rejectedRecords;

    public KayseriMunicipalParkingAdapter(
            KayseriParkingClient client,
            ObjectMapper objectMapper,
            KayseriRecordValidator validator,
            KayseriNormalizer normalizer,
            MeterRegistry registry) {
        this.client = client;
        this.objectMapper = objectMapper;
        this.validator = validator;
        this.normalizer = normalizer;
        this.rejectedRecords = new MunicipalRejectedRecordObserver(
                registry, SOURCE_KEY, REJECTED_RECORDS_METRIC, "CBNO");
    }

    @Override
    public String sourceKey() {
        return SOURCE_KEY;
    }

    @Override
    public ParkingDataProviderId providerId() {
        return ParkingDataProviderId.KAYSERI;
    }

    @Override
    public Set<ProviderCapability> capabilities() {
        return Set.of(ProviderCapability.FACILITY_INVENTORY);
    }

    @Override
    public ReconciliationMode reconciliationMode() {
        return ReconciliationMode.UPSERT_ONLY;
    }

    @Override
    public JsonNode fetch() {
        return client.fetch();
    }

    @Override
    public SchemaFingerprint validateContract(JsonNode payload) {
        SchemaFingerprint fingerprint = SchemaFingerprint.fromArray(payload, KayseriParkingClient.REQUIRED_FIELDS);
        if (!fingerprint.fields().containsAll(KayseriParkingClient.REQUIRED_FIELDS)) {
            throw new IllegalArgumentException("Kayseri contract missing required keys");
        }
        return fingerprint;
    }

    @Override
    public List<NormalizedMunicipalFacility> normalizeFacilities(JsonNode payload, Instant fetchedAt) {
        List<NormalizedMunicipalFacility> result = new ArrayList<>();
        for (KayseriParkingRecordDto record : accept(payload).records()) {
            result.add(normalizer.facility(record));
        }
        return result;
    }

    @Override
    public List<NormalizedMunicipalOccupancy> normalizeOccupancy(JsonNode payload, Instant fetchedAt) {
        // A run calls this once (and normalizeFacilities twice), so the rejected records are named here.
        rejectedRecords.observe(accept(payload).rejections());
        // Inventory-only: never invent occupancy from capacity or names.
        return List.of();
    }

    /** The valid records, the first one of each CBNO, and why the others were rejected. */
    private Accepted accept(JsonNode payload) {
        List<KayseriParkingRecordDto> records = new ArrayList<>();
        List<Rejection> rejections = new ArrayList<>();
        Set<String> seenIds = new HashSet<>();
        for (FeedRecords.Element<KayseriParkingRecordDto> element : elements(payload)) {
            KayseriParkingRecordDto record = element.record();
            if (element.unreadable() && element.unreadableId() != null) {
                String externalId = element.unreadableId();
                rejections.add(new Rejection(externalId,
                        List.of(seenIds.add(externalId) ? FeedRecords.RECORD_UNREADABLE : REPEATED_ID)));
                continue;
            }
            if (record == null || record.cbno() == null || record.cbno().isBlank()) {
                rejections.add(new Rejection(null, element.unreadable()
                        ? List.of(FeedRecords.RECORD_UNREADABLE) : validator.validate(record).errors()));
                continue;
            }
            String externalId = record.cbno().trim();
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

    private record Accepted(List<KayseriParkingRecordDto> records, List<Rejection> rejections) {}

    private List<FeedRecords.Element<KayseriParkingRecordDto>> elements(JsonNode payload) {
        return FeedRecords.elements(objectMapper, payload, KayseriParkingRecordDto.class, "CBNO",
                KayseriParkingRecordDto::cbno);
    }
}
