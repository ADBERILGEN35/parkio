package com.parkio.parking.infrastructure.izum;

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
import com.parkio.parking.infrastructure.client.IzumParkingClient;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.springframework.stereotype.Component;

@Component
public class IzumMunicipalParkingAdapter implements MunicipalParkingSourceAdapter {
    public static final String SOURCE_KEY = "izmir-izum-otoparklar";
    private static final Set<String> REQUIRED = Set.of("ufid", "lat", "lng", "occupancy");

    private final IzumParkingClient client;
    private final ObjectMapper objectMapper;
    private final IzumRecordValidator validator;
    private final IzumNormalizer normalizer;
    private final IzumStatusObserver statusObserver;
    private final IzumRejectedRecordObserver rejectedRecordObserver;

    public IzumMunicipalParkingAdapter(
            IzumParkingClient client, ObjectMapper objectMapper,
            IzumRecordValidator validator, IzumNormalizer normalizer, IzumStatusObserver statusObserver,
            IzumRejectedRecordObserver rejectedRecordObserver) {
        this.client = client;
        this.objectMapper = objectMapper;
        this.validator = validator;
        this.normalizer = normalizer;
        this.statusObserver = statusObserver;
        this.rejectedRecordObserver = rejectedRecordObserver;
    }

    @Override public String sourceKey() { return SOURCE_KEY; }

    @Override
    public ParkingDataProviderId providerId() {
        return ParkingDataProviderId.IZUM;
    }

    @Override
    public Set<ProviderCapability> capabilities() {
        return Set.of(ProviderCapability.FACILITY_INVENTORY, ProviderCapability.LIVE_OCCUPANCY);
    }

    @Override
    public ReconciliationMode reconciliationMode() {
        return ReconciliationMode.AUTHORITATIVE_FULL_SET;
    }

    @Override public JsonNode fetch() { return client.fetch(); }

    @Override
    public SchemaFingerprint validateContract(JsonNode payload) {
        SchemaFingerprint fingerprint = SchemaFingerprint.fromArray(payload, REQUIRED);
        if (!fingerprint.fields().containsAll(REQUIRED)) {
            throw new IllegalArgumentException("IZUM contract missing required keys");
        }
        return fingerprint;
    }

    @Override
    public List<NormalizedMunicipalFacility> normalizeFacilities(JsonNode payload, Instant fetchedAt) {
        List<NormalizedMunicipalFacility> result = new ArrayList<>();
        for (IzumParkingRecordDto record : accept(payload).records()) {
            result.add(normalizer.facility(record));
        }
        return result;
    }

    /**
     * Normalizes one sync run's occupancy, and reports statuses outside the known vocabulary and the
     * records the run rejected. The reports are made here because a run normalizes its occupancy once
     * and its facilities twice (once more to count the valid ones).
     */
    @Override
    public List<NormalizedMunicipalOccupancy> normalizeOccupancy(JsonNode payload, Instant fetchedAt) {
        Accepted accepted = accept(payload);
        List<NormalizedMunicipalOccupancy> result = new ArrayList<>();
        for (IzumParkingRecordDto record : accepted.records()) {
            result.add(normalizer.occupancy(record, fetchedAt));
        }
        statusObserver.observe(accepted.records());
        rejectedRecordObserver.observe(accepted.rejections());
        return result;
    }

    /** The records this payload rejects, by id and reasons, for the sync run's stable-rejected-set check. */
    @Override
    public List<RejectedMunicipalRecord> rejectedRecords(JsonNode payload) {
        return accept(payload).rejections().stream()
                .map(rejection -> new RejectedMunicipalRecord(rejection.id(), rejection.reasons()))
                .toList();
    }

    /** The valid records, the first one of each ufid, and why the others were left out. */
    private Accepted accept(JsonNode payload) {
        List<IzumParkingRecordDto> records = new ArrayList<>();
        List<IzumRejectedRecordObserver.Rejection> rejections = new ArrayList<>();
        Set<String> seenUfids = new HashSet<>();
        for (FeedRecords.Element<IzumParkingRecordDto> element : elements(payload)) {
            IzumParkingRecordDto record = element.record();
            if (element.unreadable()) {
                // Rejected under the ufid it still names, so a reconcile keeps that car park.
                rejections.add(new IzumRejectedRecordObserver.Rejection(
                        element.unreadableId(), List.of(FeedRecords.RECORD_UNREADABLE)));
                continue;
            }
            MunicipalRecordValidation validation = validator.validate(record);
            if (!validation.valid()) {
                rejections.add(new IzumRejectedRecordObserver.Rejection(
                        record == null ? null : record.ufid(), validation.errors()));
            } else if (!seenUfids.add(record.ufid())) {
                // One car park listed twice: the first record wins, the repeat counts as rejected.
                rejections.add(new IzumRejectedRecordObserver.Rejection(
                        record.ufid(), List.of(IzumRejectedRecordObserver.REPEATED_UFID)));
            } else {
                records.add(record);
            }
        }
        return new Accepted(records, rejections);
    }

    private record Accepted(
            List<IzumParkingRecordDto> records, List<IzumRejectedRecordObserver.Rejection> rejections) {}

    private List<FeedRecords.Element<IzumParkingRecordDto>> elements(JsonNode payload) {
        return FeedRecords.elements(objectMapper, payload, IzumParkingRecordDto.class, "ufid",
                IzumParkingRecordDto::ufid);
    }
}
