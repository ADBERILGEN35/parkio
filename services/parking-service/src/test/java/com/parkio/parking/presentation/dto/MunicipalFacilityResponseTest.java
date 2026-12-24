package com.parkio.parking.presentation.dto;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.MunicipalFacilityQueryService;
import com.parkio.parking.application.RegistryPublicationService;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalHoursAndFees;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalOpenState;
import com.parkio.parking.externalsource.MunicipalOpeningHours;
import com.parkio.parking.externalsource.MunicipalSourceFacts;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class MunicipalFacilityResponseTest {
    private final MunicipalFacilityQueryService.FacilityView view = new MunicipalFacilityQueryService.FacilityView(
            UUID.fromString("00000000-0000-0000-0000-000000000101"),
            "Konak Parking", "IZUM", MunicipalFacilityType.OFF_STREET, "Konak", 38.42, 27.14,
            100, 25, 75, MunicipalOccupancyFreshness.LIVE, "Attribution", "IZUM",
                Instant.parse("2026-07-30T12:00:00Z"), MunicipalSourceIdentity.IZUM,
            com.parkio.parking.externalsource.MunicipalAccessClassification.PUBLIC);

    @Test
    void provenanceDisabledKeepsAdditiveRegistryFieldsNull() {
        MunicipalFacilityResponse response = MunicipalFacilityResponse.from(
                view, RegistryPublicationService.Enrichment.hidden());

        assertThat(response.contributingSourceKeys()).isNull();
        assertThat(response.selectedFieldProvenanceSummary()).isNull();
        assertThat(response.registryConfidenceOrReviewStatus()).isNull();
    }

    @Test
    void publishedEnrichmentExposesOnlyBoundedProvenanceNotScoresOrReviewNotes() throws Exception {
        MunicipalFacilityResponse response = MunicipalFacilityResponse.from(
                view,
                new RegistryPublicationService.Enrichment(
                        List.of(MunicipalSourceIdentity.IZUM, MunicipalSourceIdentity.OSM),
                        Map.of(
                                "NAME", MunicipalSourceIdentity.IZUM,
                                "COORDINATES", MunicipalSourceIdentity.OSM),
                        null));
        String json = new ObjectMapper().findAndRegisterModules().writeValueAsString(response);
        JsonNode root = new ObjectMapper().findAndRegisterModules().readTree(json);

        assertThat(response.contributingSourceKeys()).hasSize(2);
        assertThat(response.selectedFieldProvenanceSummary())
                .containsEntry("NAME", MunicipalSourceIdentity.IZUM)
                .containsEntry("COORDINATES", MunicipalSourceIdentity.OSM);
        assertThat(response.registryConfidenceOrReviewStatus()).isNull();
        assertThat(root.get("registryConfidenceOrReviewStatus").isNull()).isTrue();
        assertThat(json).doesNotContain(
                "totalScore", "scoreComponents", "reviewedBy", "rejectionReason",
                "REVIEW_REQUIRED", "PROVENANCE_RECORDED", "confidence", "candidate",
                "source_record_id", "selection_reason");
        assertThat(json).doesNotContain("izelman-open-parking-facilities:CURRENT");
    }

    @Test
    void osmNullAvailabilityRemainsCompatibleWithProvenance() {
        MunicipalFacilityQueryService.FacilityView osmView = new MunicipalFacilityQueryService.FacilityView(
                UUID.fromString("00000000-0000-0000-0000-000000000102"),
                "OSM Lot", null, MunicipalFacilityType.OFF_STREET, "Alsancak", 38.43, 27.15,
                40, null, null, MunicipalOccupancyFreshness.UNAVAILABLE,
                "OpenStreetMap contributors", "OpenStreetMap",
                Instant.parse("2026-07-30T12:00:00Z"), null,
                com.parkio.parking.externalsource.MunicipalAccessClassification.PUBLIC);

        MunicipalFacilityResponse response = MunicipalFacilityResponse.from(
                osmView,
                new RegistryPublicationService.Enrichment(
                        List.of(MunicipalSourceIdentity.OSM),
                        Map.of("NAME", MunicipalSourceIdentity.OSM),
                        null));

        assertThat(response.availableSpaces()).isNull();
        assertThat(response.occupiedSpaces()).isNull();
        assertThat(response.availabilitySource()).isNull();
        assertThat(response.selectedFieldProvenanceSummary())
                .containsEntry("NAME", MunicipalSourceIdentity.OSM);
        assertThat(response.id()).isEqualTo(osmView.id());
        assertThat(response.displayName()).isEqualTo("OSM Lot");
    }

    @Test
    void liveOccupancyPublishesOptionalOccupiedSpacesWithoutInventing() {
        MunicipalFacilityResponse response = MunicipalFacilityResponse.from(view);

        assertThat(response.availableSpaces()).isEqualTo(25);
        assertThat(response.occupiedSpaces()).isEqualTo(75);
        assertThat(response.capacityTotal()).isEqualTo(100);
    }

    @Test
    void theStatedFactsOfTheSourceAreSent() {
        MunicipalFacilityResponse response = MunicipalFacilityResponse.from(
                new MunicipalFacilityQueryService.FacilityView(
                        UUID.randomUUID(), "Bostanlı Katlı", "İZELMAN A.Ş.", MunicipalFacilityType.OFF_STREET,
                        "BOSTANLI", 38.4581, 27.0999, 254, null, null, MunicipalOccupancyFreshness.UNAVAILABLE,
                        "Attribution", "İZELMAN A.Ş.", null, null,
                        com.parkio.parking.externalsource.MunicipalAccessClassification.PUBLIC,
                        new MunicipalSourceFacts(MunicipalOpenState.CLOSED, LocalDate.parse("2022-11-25"),
                                new MunicipalHoursAndFees(
                                        new MunicipalOpeningHours("07:00", "23:00"), false, true, 15))));

        assertThat(response.openState()).isEqualTo(MunicipalOpenState.CLOSED);
        assertThat(response.sourceListDate()).isEqualTo(LocalDate.parse("2022-11-25"));
        assertThat(response.openingHours()).isEqualTo(new MunicipalOpeningHours("07:00", "23:00"));
        assertThat(response.openAroundTheClock()).isFalse();
        assertThat(response.paid()).isTrue();
        assertThat(response.firstFreeMinutes()).isEqualTo(15);
    }

    @Test
    void closedIsparkViewSerializesUnavailableWithoutSpaces() throws Exception {
        MunicipalFacilityQueryService.FacilityView closed = new MunicipalFacilityQueryService.FacilityView(
                UUID.fromString("81279bd3-5c60-42a1-81bc-8255e22a1a48"),
                "Avcılar İdo", "İSPARK", MunicipalFacilityType.OFF_STREET, "AVCILAR",
                40.9712, 28.7185, 270, null, null, MunicipalOccupancyFreshness.UNAVAILABLE,
                "Attribution", "İstanbul Büyükşehir Belediyesi / İSPARK",
                Instant.parse("2026-09-25T07:14:19Z"), null,
                com.parkio.parking.externalsource.MunicipalAccessClassification.PUBLIC);
        MunicipalFacilityResponse response = MunicipalFacilityResponse.from(closed);
        String json = new ObjectMapper().findAndRegisterModules().writeValueAsString(response);
        JsonNode root = new ObjectMapper().findAndRegisterModules().readTree(json);

        assertThat(response.availableSpaces()).isNull();
        assertThat(response.occupiedSpaces()).isNull();
        assertThat(response.freshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(response.availabilityFreshness()).isNull();
        assertThat(root.get("availableSpaces").isNull()).isTrue();
        assertThat(root.get("occupiedSpaces").isNull()).isTrue();
        assertThat(json).doesNotContain("263");
    }
}
