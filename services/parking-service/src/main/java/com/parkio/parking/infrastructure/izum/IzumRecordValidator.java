package com.parkio.parking.infrastructure.izum;

import com.parkio.parking.externalsource.validation.MunicipalRecordValidation;
import java.util.ArrayList;
import java.util.List;
import org.springframework.stereotype.Component;

@Component
public class IzumRecordValidator {
    /** Column sizes of the link and facility tables: the database refuses a longer value. */
    static final int MAX_UFID_LENGTH = 128;
    static final int MAX_NAME_LENGTH = 512;
    /** Approximate Türkiye bounding box: a (0, 0) or swapped position is a bad record, not a car park. */
    static final double TR_LAT_MIN = 35.8;
    static final double TR_LAT_MAX = 42.3;
    static final double TR_LNG_MIN = 25.5;
    static final double TR_LNG_MAX = 45.0;

    public MunicipalRecordValidation validate(IzumParkingRecordDto record) {
        List<String> errors = new ArrayList<>();
        if (record == null) return MunicipalRecordValidation.invalid(List.of("record_missing"));
        if (record.ufid() == null || record.ufid().isBlank()) errors.add("ufid_missing");
        else if (record.ufid().length() > MAX_UFID_LENGTH) errors.add("ufid_too_long");
        if (record.name() == null || record.name().isBlank()) errors.add("name_missing");
        else if (record.name().length() > MAX_NAME_LENGTH) errors.add("name_too_long");
        if (record.lat() == null || !Double.isFinite(record.lat())
                || record.lat() < TR_LAT_MIN || record.lat() > TR_LAT_MAX) {
            errors.add("latitude_invalid");
        }
        if (record.lng() == null || !Double.isFinite(record.lng())
                || record.lng() < TR_LNG_MIN || record.lng() > TR_LNG_MAX) {
            errors.add("longitude_invalid");
        }
        if (record.occupancy() == null || record.occupancy().total() == null) {
            errors.add("occupancy_missing");
        } else {
            Integer free = record.occupancy().total().free();
            Integer occupied = record.occupancy().total().occupied();
            if (free != null && free < 0) errors.add("free_negative");
            if (occupied != null && occupied < 0) errors.add("occupied_negative");
        }
        return errors.isEmpty() ? MunicipalRecordValidation.success() : MunicipalRecordValidation.invalid(errors);
    }
}
