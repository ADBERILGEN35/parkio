package com.parkio.user.presentation;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.user.application.FavouriteDestinationApplicationService;
import com.parkio.user.application.FavouriteParkingApplicationService;
import com.parkio.user.application.RecentDestinationApplicationService;
import com.parkio.user.application.RecentParkingApplicationService;
import com.parkio.user.application.SavedPlaceApplicationService;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.stream.Stream;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * What saved places, favourites and recents answer while their server switch is off (the default, and production
 * until the owner turns them on). Web and mobile treat this answer as "feature not offered" and hide the feature,
 * so it must not depend on the request: every endpoint answers 404 with its *_DISABLED code, also without a user
 * id, with an unreadable body, a malformed path id or a missing parameter. Nothing reaches the services.
 */
class PlacesSwitchedOffContractTest {

    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-12-10T09:00:00Z"), ZoneOffset.UTC);
    private static final String SOME_ID = "00000000-0000-4000-8000-00000000f001";

    private final SavedPlaceApplicationService savedPlaces = mock(SavedPlaceApplicationService.class);
    private final FavouriteDestinationApplicationService favouriteDestinations =
            mock(FavouriteDestinationApplicationService.class);
    private final FavouriteParkingApplicationService favouriteParking = mock(FavouriteParkingApplicationService.class);
    private final RecentDestinationApplicationService recentDestinations =
            mock(RecentDestinationApplicationService.class);
    private final RecentParkingApplicationService recentParking = mock(RecentParkingApplicationService.class);

    private final MockMvc mvc = MockMvcBuilders.standaloneSetup(
                    new SavedPlaceController(savedPlaces, false),
                    new FavouriteDestinationController(favouriteDestinations, false),
                    new FavouriteParkingController(favouriteParking, false),
                    new RecentDestinationController(recentDestinations, false),
                    new RecentParkingController(recentParking, false))
            .setControllerAdvice(new GlobalExceptionHandler(CLOCK))
            .build();

    static Stream<Arguments> endpoints() {
        return Stream.of(
                Arguments.of("GET", "/api/v1/places/saved", "SAVED_PLACES_DISABLED"),
                Arguments.of("PUT", "/api/v1/places/saved/home", "SAVED_PLACES_DISABLED"),
                Arguments.of("PUT", "/api/v1/places/saved/work", "SAVED_PLACES_DISABLED"),
                Arguments.of("POST", "/api/v1/places/saved", "SAVED_PLACES_DISABLED"),
                Arguments.of("PUT", "/api/v1/places/saved/" + SOME_ID, "SAVED_PLACES_DISABLED"),
                Arguments.of("DELETE", "/api/v1/places/saved/" + SOME_ID, "SAVED_PLACES_DISABLED"),
                Arguments.of("DELETE", "/api/v1/places/saved/home", "SAVED_PLACES_DISABLED"),
                Arguments.of("PUT", "/api/v1/places/saved/not-a-uuid", "SAVED_PLACES_DISABLED"),
                Arguments.of("GET", "/api/v1/places/favourites/destinations", "FAVOURITES_DISABLED"),
                Arguments.of("POST", "/api/v1/places/favourites/destinations", "FAVOURITES_DISABLED"),
                Arguments.of("PUT", "/api/v1/places/favourites/destinations/" + SOME_ID, "FAVOURITES_DISABLED"),
                Arguments.of("DELETE", "/api/v1/places/favourites/destinations/" + SOME_ID, "FAVOURITES_DISABLED"),
                Arguments.of("GET", "/api/v1/places/favourites/parking", "FAVOURITES_DISABLED"),
                Arguments.of("POST", "/api/v1/places/favourites/parking", "FAVOURITES_DISABLED"),
                Arguments.of("DELETE", "/api/v1/places/favourites/parking/" + SOME_ID, "FAVOURITES_DISABLED"),
                Arguments.of("GET", "/api/v1/places/favourites/parking/status", "FAVOURITES_DISABLED"),
                Arguments.of("GET", "/api/v1/places/recents/destinations", "RECENTS_DISABLED"),
                Arguments.of("POST", "/api/v1/places/recents/destinations", "RECENTS_DISABLED"),
                Arguments.of("DELETE", "/api/v1/places/recents/destinations/" + SOME_ID, "RECENTS_DISABLED"),
                Arguments.of("DELETE", "/api/v1/places/recents/destinations", "RECENTS_DISABLED"),
                Arguments.of("GET", "/api/v1/places/recents/parking", "RECENTS_DISABLED"),
                Arguments.of("POST", "/api/v1/places/recents/parking", "RECENTS_DISABLED"),
                Arguments.of("DELETE", "/api/v1/places/recents/parking/" + SOME_ID, "RECENTS_DISABLED"),
                Arguments.of("DELETE", "/api/v1/places/recents/parking", "RECENTS_DISABLED"));
    }

    @ParameterizedTest(name = "{0} {1} -> 404 {2}")
    @MethodSource("endpoints")
    void everyEndpointAnswersNotFoundWithItsDisabledCode(String method, String path, String code)
            throws Exception {
        mvc.perform(request(HttpMethod.valueOf(method), path)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{not json"))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value(code));

        mvc.perform(request(HttpMethod.valueOf(method), path).header("X-User-Id", SOME_ID))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value(code));

        verifyNoInteractions(savedPlaces, favouriteDestinations, favouriteParking, recentDestinations,
                recentParking);
    }
}
