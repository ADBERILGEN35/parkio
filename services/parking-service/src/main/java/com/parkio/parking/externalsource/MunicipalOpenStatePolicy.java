package com.parkio.parking.externalsource;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Locale;

/**
 * What a source says about a car park being open, read from the metadata stored with its link: İSPARK's
 * {@code isOpen} and İZUM's {@code status}. Working hours decide nothing: İSPARK lists car parks as open for 24
 * hours and closed at the same moment.
 *
 * <p>The words are as old as the reading they came with; the caller drops them when that reading is stale.
 */
public final class MunicipalOpenStatePolicy {
    private static final ObjectMapper MAPPER = new ObjectMapper();

    private MunicipalOpenStatePolicy() {}

    /** The stated state; {@code null} when the source has no word for it or the value is not one of its own. */
    public static MunicipalOpenState stated(String sourceKey, String sourceMetadataJson) {
        if (MunicipalSourceIdentity.isIspark(sourceKey)) {
            return switch (IsparkOccupancyPublicationPolicy.classifyStoredMetadata(sourceMetadataJson)) {
                case OPEN -> MunicipalOpenState.OPEN;
                case CLOSED -> MunicipalOpenState.CLOSED;
                case UNKNOWN -> null;
            };
        }
        if (MunicipalSourceIdentity.isIzum(sourceKey)) {
            return izumStatus(sourceMetadataJson);
        }
        return null;
    }

    private static MunicipalOpenState izumStatus(String sourceMetadataJson) {
        if (sourceMetadataJson == null || sourceMetadataJson.isBlank()) {
            return null;
        }
        JsonNode status;
        try {
            status = MAPPER.readTree(sourceMetadataJson).path("status");
        } catch (Exception unreadable) {
            return null;
        }
        return switch (status.asText("").trim().toLowerCase(Locale.ROOT)) {
            case "opened" -> MunicipalOpenState.OPEN;
            case "closed" -> MunicipalOpenState.CLOSED;
            default -> null;
        };
    }
}
