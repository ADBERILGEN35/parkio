package com.parkio.user.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Locale;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class UserVehicleProfileTest {

    private static final UUID PROFILE = UUID.fromString("00000000-0000-4000-8000-00000000b001");
    /** Upper-cases to "SS", so 16 of them are 32 characters stored. */
    private static final String SHARP_S = "ß";

    @Test
    void thePlateIsUpperCasedTheSameWayWhateverTheServerLocale() {
        Locale previous = Locale.getDefault();
        try {
            Locale.setDefault(Locale.forLanguageTag("tr-TR"));

            UserVehicleProfile vehicle = UserVehicleProfile.create(PROFILE, VehicleType.SEDAN, " 34 abi 12 ");

            assertThat(vehicle.plate()).isEqualTo("34 ABI 12");
        } finally {
            Locale.setDefault(previous);
        }
    }

    @Test
    void aPlateLongerThanTheColumnOnceUpperCasedIsRefused() {
        String plate = SHARP_S.repeat(16);

        assertThatThrownBy(() -> UserVehicleProfile.create(PROFILE, null, plate))
                .isInstanceOf(IllegalArgumentException.class);
        UserVehicleProfile existing = UserVehicleProfile.create(PROFILE, null, "35ABC123");
        assertThatThrownBy(() -> existing.replace(null, plate))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(existing.plate()).isEqualTo("35ABC123");
    }

    @Test
    void surroundingSpacesDoNotCountTowardsTheLimit() {
        UserVehicleProfile vehicle = UserVehicleProfile.create(PROFILE, null, "  34abc1234567890  ");

        assertThat(vehicle.plate()).isEqualTo("34ABC1234567890");
        assertThat(UserVehicleProfile.create(PROFILE, null, "   ").plate()).isNull();
    }
}
