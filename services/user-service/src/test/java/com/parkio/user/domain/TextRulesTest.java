package com.parkio.user.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.user.domain.exception.InvalidFieldException;
import com.parkio.user.domain.place.FavouriteDestination;
import com.parkio.user.domain.place.PlaceDestinationSource;
import com.parkio.user.domain.place.PlaceIdentity;
import com.parkio.user.domain.place.RecentDestination;
import com.parkio.user.domain.place.SavedPlace;
import com.parkio.user.domain.place.SavedPlaceKind;
import java.time.Instant;
import java.util.UUID;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * U+0000 cannot be stored in a PostgreSQL text column: every free-text field a user sends refuses it with a field
 * error (400 VALIDATION_FAILED) instead of reaching the database and answering 500. A display name refuses every
 * control character (C22).
 */
class TextRulesTest {

    private static final UUID PROFILE = UUID.fromString("00000000-0000-4000-8000-00000000f101");
    private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
    private static final String NUL = "\u0000";

    @ParameterizedTest
    @ValueSource(strings = {"\u0000Ali Veli", "Ali Veli\u0007", "\u001fAli Veli", "Ali \u007fVeli", "Ali Veli\u0085",
            "Ali\u0000Veli", "Ali\tVeli", "Ali Veli\n"})
    void aDisplayNameWithAControlCharacterIsInvalid(String name) {
        assertThat(UserProfile.isValidDisplayName(name)).isFalse();
        UserProfile profile = UserProfile.create(PROFILE, null, "Synthetic Driver", null, null, NOW);
        expectFieldError(() -> profile.update(name, null, null), "displayName");
        assertThat(profile.displayName()).isEqualTo("Synthetic Driver");
    }

    @ParameterizedTest
    @ValueSource(strings = {"Ali\tVeli", "Ali\nVeli", "Ali\u007fVeli", "Ali\u0085Veli"})
    void aStoredNameFromBeforeTheRuleLoadsAndAnotherFieldCanChange(String storedName) {
        UserProfile stored = new UserProfile(UUID.randomUUID(), UUID.randomUUID(), null, storedName, null, null,
                UserStatus.ACTIVE, null, NOW, 0L);

        stored.update(null, "0532 111 22 33", "Izmir");
        assertThat(stored.displayName()).isEqualTo(storedName);
        assertThat(stored.city()).isEqualTo("Izmir");
        // A form that sends every field back sends the stored name: it stays.
        stored.update(storedName, null, null);
        assertThat(stored.displayName()).isEqualTo(storedName);
        // A new name must follow the rule.
        expectFieldError(() -> stored.update(storedName + "\u0007", null, null), "displayName");
        stored.update("Ali Veli", null, null);
        assertThat(stored.displayName()).isEqualTo("Ali Veli");
    }

    @Test
    void aDisplayNameWithoutControlCharactersStaysValid() {
        assertThat(UserProfile.isValidDisplayName("  Ali Veli  ")).isTrue();
        assertThat(UserProfile.isValidDisplayName("Şule\u200bÖz")).isTrue();
    }

    @Test
    void everyOtherFreeTextFieldRefusesNulWithAFieldError() {
        UserProfile profile = UserProfile.create(PROFILE, null, "Synthetic Driver", null, null, NOW);
        expectFieldError(() -> profile.update(null, null, "Iz" + NUL + "mir"), "city");
        expectFieldError(() -> SavedPlace.create(PROFILE, SavedPlaceKind.CUSTOM, "Mar" + NUL + "ket", 38.4, 27.1,
                PlaceDestinationSource.MAP_PIN, null, null, NOW), "label");
        expectFieldError(() -> SavedPlace.create(PROFILE, SavedPlaceKind.HOME, null, 38.4, 27.1,
                PlaceDestinationSource.MAP_PIN, null, "Kar" + NUL + "siyaka", NOW), "subtitle");
        expectFieldError(() -> PlaceIdentity.of("osm" + NUL, "N9"), "provider");
        expectFieldError(() -> PlaceIdentity.of("osm", "N" + NUL), "providerPlaceId");
        expectFieldError(() -> FavouriteDestination.create(PROFILE, NUL + "Kordon", 38.4, 27.1,
                PlaceDestinationSource.MAP_PIN, null, null, NOW), "label");
        expectFieldError(() -> RecentDestination.create(PROFILE, "Kordon", 38.4, 27.1,
                PlaceDestinationSource.MAP_PIN, null, NUL, NOW), "subtitle");
        UserPreference preference = UserPreference.createDefault(PROFILE);
        expectFieldError(() -> preference.mirrorHomeLocation(38.4, 27.1, "E" + NUL + "v"), "homeLabel");
        // The plate and phone rule (C15) already refuses every control character.
        expectFieldError(() -> ContactFormat.acceptPlate("34" + NUL + "AB12", null), "plate");
        expectFieldError(() -> ContactFormat.acceptPhoneNumber("0532" + NUL + "1112233", null), "phoneNumber");
    }

    private static void expectFieldError(ThrowingCallable call, String field) {
        assertThatThrownBy(call).isInstanceOfSatisfying(InvalidFieldException.class,
                ex -> assertThat(ex.field()).isEqualTo(field));
    }
}
