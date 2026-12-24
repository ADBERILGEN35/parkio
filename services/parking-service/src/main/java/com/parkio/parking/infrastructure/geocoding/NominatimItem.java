package com.parkio.parking.infrastructure.geocoding;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.parkio.parking.application.geocoding.FoldedText;

/**
 * Local, minimal view of a Nominatim {@code /search} (jsonv2) result item — only
 * the fields the mapping needs. Never shared across services. Unknown fields are
 * ignored (Nominatim returns many extra keys). {@code place_id} arrives as a JSON
 * number and is coerced to String. {@code category} and {@code type} are the OpenStreetMap key and value that
 * make the item a place, such as {@code railway} and {@code station}.
 */
@JsonIgnoreProperties(ignoreUnknown = true)
public record NominatimItem(
        String place_id,
        String display_name,
        String name,
        String category,
        String type,
        String lat,
        String lon,
        NominatimAddress address) {

    /** What the place is, such as {@code railway/station}. */
    String kind() {
        return category + "/" + type;
    }

    String nameAndProvince() {
        return FoldedText.of(name) + "/" + FoldedText.of(address == null ? null : address.province());
    }
}
