package com.parkio.parking.externalsource.registry;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.MunicipalSourcePublicationPolicy;
import com.parkio.parking.infrastructure.config.IzelmanProperties;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import java.util.Arrays;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class PublicProvenancePublicationPolicyTest {
    private PublicProvenancePublicationPolicy policy;

    @BeforeEach
    void setUp() {
        MunicipalSourceProperties municipal = new MunicipalSourceProperties();
        municipal.getOsm().setPublicationEnabled(true);
        IzelmanProperties izelman = new IzelmanProperties();
        izelman.setFacilityPublicationEnabled(false);
        policy = new PublicProvenancePublicationPolicy(
                new MunicipalSourcePublicationPolicy(municipal, izelman));
    }

    @Test
    void projectsAllowListedPublishableFieldsAsSourceKeyOnly() {
        var result = policy.project(List.of(
                new PublicProvenancePublicationPolicy.FieldSource("NAME", MunicipalSourceIdentity.IZUM),
                new PublicProvenancePublicationPolicy.FieldSource(
                        "COORDINATES", MunicipalSourceIdentity.OSM),
                new PublicProvenancePublicationPolicy.FieldSource(
                        "TARIFF_ASSIGNMENT", "izelman-open-parking-facilities"),
                new PublicProvenancePublicationPolicy.FieldSource(
                        "ACCESS", MunicipalSourceIdentity.OSM)));

        assertThat(result.selectedFieldProvenanceSummary())
                .containsEntry("NAME", MunicipalSourceIdentity.IZUM)
                .containsEntry("COORDINATES", MunicipalSourceIdentity.OSM)
                .doesNotContainKey("TARIFF_ASSIGNMENT")
                .doesNotContainKey("ACCESS");
        assertThat(result.contributingSourceKeys())
                .containsExactly(MunicipalSourceIdentity.IZUM, MunicipalSourceIdentity.OSM);
        assertThat(result.selectedFieldProvenanceSummary().values())
                .noneMatch(value -> value.contains(":") || value.contains("REVIEW") || value.contains("CURRENT"));
    }

    @Test
    void omitsUnpublishedIzelmanSources() {
        var result = policy.project(List.of(
                new PublicProvenancePublicationPolicy.FieldSource(
                        "NAME", "izelman-open-parking-facilities"),
                new PublicProvenancePublicationPolicy.FieldSource(
                        "ADDRESS", MunicipalSourceIdentity.IZUM)));

        assertThat(result.selectedFieldProvenanceSummary())
                .containsOnlyKeys("ADDRESS")
                .containsEntry("ADDRESS", MunicipalSourceIdentity.IZUM);
        assertThat(result.contributingSourceKeys()).containsExactly(MunicipalSourceIdentity.IZUM);
    }

    /**
     * Decision D-F1: provenance publication stays on in the running deployment because it names only which public
     * source supplied a field that the facility answer already shows. This pins the allow-list field by field: a
     * new registry field, or a widened list, stays unpublished until this test is changed with it.
     */
    @Test
    void onlyTheFieldsTheFacilityAnswerShowsArePublishedEvenFromAPublishableSource() {
        List<PublicProvenancePublicationPolicy.FieldSource> everyField = Arrays.stream(RegistryField.values())
                .map(field -> new PublicProvenancePublicationPolicy.FieldSource(
                        field.name(), MunicipalSourceIdentity.IZUM))
                .toList();

        var result = policy.project(everyField);

        assertThat(result.selectedFieldProvenanceSummary()).containsOnlyKeys(
                "NAME", "COORDINATES", "ADDRESS", "OPERATOR", "FACILITY_TYPE", "STATIC_CAPACITY", "ATTRIBUTION");
        assertThat(PublicProvenancePublicationPolicy.PUBLIC_FIELD_ALLOWLIST)
                .doesNotContain("DISTRICT", "ACCESS", "OPENING_STATUS", "TARIFF_ASSIGNMENT");
        assertThat(result.contributingSourceKeys()).containsExactly(MunicipalSourceIdentity.IZUM);
    }

    @Test
    void nullOrEmptyRowsYieldEmptyProjection() {
        assertThat(policy.project(null).isEmpty()).isTrue();
        assertThat(policy.project(List.of()).isEmpty()).isTrue();
    }

    @Test
    void sourceFamilyLabelIsBounded() {
        assertThat(PublicProvenancePublicationPolicy.sourceFamilyLabel(List.of()))
                .isEqualTo("none");
        assertThat(PublicProvenancePublicationPolicy.sourceFamilyLabel(
                        List.of(MunicipalSourceIdentity.IZUM)))
                .isEqualTo("izum");
        assertThat(PublicProvenancePublicationPolicy.sourceFamilyLabel(
                        List.of(MunicipalSourceIdentity.OSM)))
                .isEqualTo("osm");
        assertThat(PublicProvenancePublicationPolicy.sourceFamilyLabel(
                        List.of(MunicipalSourceIdentity.IZUM, MunicipalSourceIdentity.OSM)))
                .isEqualTo("mixed");
    }
}
