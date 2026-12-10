package com.parkio.user.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.user.domain.exception.InvalidFieldException;
import java.util.Locale;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class UserVehicleProfileTest {

    private static final UUID PROFILE = UUID.fromString("00000000-0000-4000-8000-00000000b001");

    @Test
    void thePlateIsStoredInItsNormalFormWhateverTheServerLocale() {
        Locale previous = Locale.getDefault();
        try {
            Locale.setDefault(Locale.forLanguageTag("tr-TR"));

            UserVehicleProfile vehicle = UserVehicleProfile.create(PROFILE, VehicleType.SEDAN, " 34 abi 12 ");

            assertThat(vehicle.plate()).isEqualTo("34ABI12");
        } finally {
            Locale.setDefault(previous);
        }
    }

    @Test
    void aPlateBreakingTheRuleIsRefusedAndTheStoredOneStays() {
        assertThatThrownBy(() -> UserVehicleProfile.create(PROFILE, null, "<b>35A1</b>"))
                .isInstanceOf(InvalidFieldException.class);
        UserVehicleProfile existing = UserVehicleProfile.create(PROFILE, null, "35ABC123");
        assertThatThrownBy(() -> existing.replace(VehicleType.SUV, "\u00df".repeat(6)))
                .isInstanceOf(InvalidFieldException.class);
        assertThat(existing.plate()).isEqualTo("35ABC123");
        assertThat(existing.vehicleType()).isNull();
    }

    @Test
    void aPlateStoredBeforeTheRuleDoesNotBlockChangingTheVehicleType() {
        UserVehicleProfile stored = new UserVehicleProfile(UUID.randomUUID(), PROFILE, VehicleType.SEDAN,
                "<B>35A1</B>", 3L);

        stored.replace(VehicleType.SUV, " <B>35A1</B> ");

        assertThat(stored.vehicleType()).isEqualTo(VehicleType.SUV);
        assertThat(stored.plate()).isEqualTo("<B>35A1</B>");
    }

    @Test
    void anEmptyOrMissingPlateMeansNoPlate() {
        assertThat(UserVehicleProfile.create(PROFILE, null, "   ").plate()).isNull();
        assertThat(UserVehicleProfile.create(PROFILE, null, null).plate()).isNull();
    }
}
