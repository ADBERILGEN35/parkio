package com.parkio.parking.application.geocoding;

import static com.parkio.parking.application.geocoding.GeocodeCaller.ANONYMOUS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.geocoding.CarParkNames.Found;
import com.parkio.parking.application.port.AccountSearchShare;
import com.parkio.parking.application.port.AnonymousSearchShare;
import com.parkio.parking.application.port.GeocodingCache;
import com.parkio.parking.application.port.GeocodingProvider;
import com.parkio.parking.infrastructure.config.GeocodingProperties;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/**
 * Orchestration tests for {@link GeocodingService}: validation bounds, cache-aside
 * behavior, and graceful degradation. Provider and cache are mocked, so these are
 * fast and need no Spring context.
 */
@ExtendWith(MockitoExtension.class)
class GeocodingServiceTest {

    private static final UUID ACCOUNT = new UUID(0, 7);
    private static final GeocodeCaller SIGNED_IN = GeocodeCaller.signedIn(ACCOUNT);

    @Mock
    private GeocodingProvider provider;

    @Mock
    private GeocodingCache cache;

    @Mock
    private AccountSearchShare accountShare;

    @Mock
    private AnonymousSearchShare anonymousShare;

    @Mock
    private CarParkNames carParkNames;

    @BeforeEach
    void noCarParkIsCalledLikeThat() {
        lenient().when(carParkNames.find(any(), any(), any())).thenReturn(Found.NOTHING);
    }

    @BeforeEach
    void theShareOfTheAccountIsNotUsedUp() {
        lenient().when(accountShare.take(any(), anyLong())).thenReturn(true);
    }

    private GeocodingService service() {
        return new GeocodingService(provider, cache, accountShare, anonymousShare, carParkNames,
                new GeocodingProperties());
    }

    private GeocodingService service(String countryCodes, String language) {
        GeocodingProperties properties = new GeocodingProperties();
        properties.getProvider().setCountryCodes(countryCodes);
        properties.getProvider().setLanguage(language);
        return new GeocodingService(provider, cache, accountShare, anonymousShare, carParkNames, properties);
    }

    private static GeocodeResult sample() {
        return new GeocodeResult("1", "Konak Pier, İzmir", "Konak Pier", "Konak, İzmir", 38.42, 27.14);
    }

    @Test
    void rejectsQueryShorterThanThreeChars() {
        assertThatThrownBy(() -> service().search("ab", 5, null, SIGNED_IN))
                .isInstanceOf(IllegalArgumentException.class);
        verifyNoInteractions(provider, cache);
    }

    @Test
    void rejectsQueryLongerThan256Chars() {
        String tooLong = "a".repeat(257);
        assertThatThrownBy(() -> service().search(tooLong, 5, null, SIGNED_IN))
                .isInstanceOf(IllegalArgumentException.class);
        verifyNoInteractions(provider, cache);
    }

    @Test
    void rejectsLimitOutOfRange() {
        assertThatThrownBy(() -> service().search("Konak Pier", 0, null, SIGNED_IN))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> service().search("Konak Pier", 11, null, SIGNED_IN))
                .isInstanceOf(IllegalArgumentException.class);
        verifyNoInteractions(provider, cache);
    }

    @Test
    void servesFromCacheWithoutCallingProvider() {
        when(cache.get(anyString())).thenReturn(Optional.of(List.of(sample())));

        GeocodeSearchOutcome outcome = service().search("Konak Pier", 5, null, SIGNED_IN);

        assertThat(outcome).isEqualTo(GeocodeSearchOutcome.answered(List.of(sample())));
        verifyNoInteractions(provider);
        verify(cache, never()).put(anyString(), anyList(), any());
    }

    @Test
    void onCacheMissCallsProviderAndStoresResult() {
        when(cache.get(anyString())).thenReturn(Optional.empty());
        when(provider.search(eq("Konak Pier"), eq(5), isNull())).thenReturn(List.of(sample()));

        GeocodeSearchOutcome outcome = service().search("  Konak Pier  ", 5, null, SIGNED_IN);

        assertThat(outcome).isEqualTo(GeocodeSearchOutcome.answered(List.of(sample())));
        // Query is trimmed before reaching the provider.
        verify(provider).search("Konak Pier", 5, null);
        verify(cache).put(anyString(), eq(List.of(sample())), eq(SIGNED_IN));
    }

    @Test
    void defaultsLimitWhenAbsent() {
        when(cache.get(anyString())).thenReturn(Optional.empty());
        when(provider.search(anyString(), anyInt(), isNull())).thenReturn(List.of());

        service().search("Konak Pier", null, null, SIGNED_IN);

        verify(provider).search("Konak Pier", GeocodingService.DEFAULT_LIMIT, null);
    }

    @Test
    void cachesEmptyResults() {
        when(cache.get(anyString())).thenReturn(Optional.empty());
        when(provider.search(anyString(), anyInt(), isNull())).thenReturn(List.of());

        GeocodeSearchOutcome outcome = service().search("nowhere place", 5, null, SIGNED_IN);

        // The provider answered: nothing matched, which is not a degraded answer.
        assertThat(outcome).isEqualTo(GeocodeSearchOutcome.answered(List.of()));
        verify(cache).put(anyString(), eq(List.of()), eq(SIGNED_IN));
    }

    @Test
    void degradesToEmptyMarkedDegradedWithoutCachingWhenProviderUnavailable() {
        when(cache.get(anyString())).thenReturn(Optional.empty());
        when(provider.search(anyString(), anyInt(), isNull()))
                .thenThrow(new GeocodingUnavailableException("down", new RuntimeException()));

        GeocodeSearchOutcome outcome = service().search("Konak Pier", 5, null, SIGNED_IN);

        assertThat(outcome).isEqualTo(GeocodeSearchOutcome.unanswered());
        // A provider outage must never poison the (negative) cache.
        verify(cache, never()).put(anyString(), anyList(), any());
        verify(provider, times(1)).search("Konak Pier", 5, null);
    }

    @Test
    void entriesOfAnotherCountryOrLanguageSettingAreNotServed() {
        when(cache.get(anyString())).thenReturn(Optional.of(List.of()));

        service("tr", "tr").search("Konak Pier", 5, null, SIGNED_IN);
        service("tr, gr", "tr").search("Konak Pier", 5, null, SIGNED_IN);
        service("tr,gr", "tr").search("Konak Pier", 5, null, SIGNED_IN);
        service("tr", "en").search("Konak Pier", 5, null, SIGNED_IN);

        ArgumentCaptor<String> keys = ArgumentCaptor.forClass(String.class);
        verify(cache, times(4)).get(keys.capture());
        assertThat(keys.getAllValues()).doesNotHaveDuplicates();
    }

    // --- near point (#811): the provider prefers the area the user is looking at ---

    @Test
    void cacheKeyWithoutNearPointHoldsTheSettingsTheLimitAndTheQuery() {
        when(cache.get(anyString())).thenReturn(Optional.of(List.of()));

        service().search("  Konak   Pier ", 5, null, SIGNED_IN);

        verify(cache).get("geo:v4:tr:tr:5:konak pier");
    }

    @Test
    void sendsTheNearPointRoundedToOneDecimalToTheProviderAndCachesUnderIt() {
        when(cache.get(anyString())).thenReturn(Optional.empty());
        when(provider.search(anyString(), anyInt(), any())).thenReturn(List.of(sample()));

        service().search("Konak Pier", 5, new GeocodeNear(38.4189, 27.1287), SIGNED_IN);

        verify(cache).get("geo:v4:tr:tr:near:38.4,27.1:5:konak pier");
        verify(provider).search("Konak Pier", 5, new GeocodeNear(38.4, 27.1));
        verify(cache).put("geo:v4:tr:tr:near:38.4,27.1:5:konak pier", List.of(sample()), SIGNED_IN);
    }

    @Test
    void nearbyPointsShareACacheEntryAndOtherAreasDoNot() {
        when(cache.get(anyString())).thenReturn(Optional.of(List.of()));

        service().search("Konak Pier", 5, new GeocodeNear(38.4189, 27.1287), SIGNED_IN);
        service().search("Konak Pier", 5, new GeocodeNear(38.3912, 27.0890), SIGNED_IN); // about 5 km away
        service().search("Konak Pier", 5, new GeocodeNear(39.9208, 32.8541), SIGNED_IN); // Ankara
        service().search("Konak Pier", 5, null, SIGNED_IN);

        ArgumentCaptor<String> keys = ArgumentCaptor.forClass(String.class);
        verify(cache, times(4)).get(keys.capture());
        List<String> all = keys.getAllValues();
        assertThat(all.get(0)).isEqualTo(all.get(1));
        assertThat(all.get(2)).isNotEqualTo(all.get(0));
        assertThat(all.get(3)).isNotIn(all.get(0), all.get(2));
        verifyNoInteractions(provider);
    }

    @Test
    void cacheKeyWritesDecimalsWithADotUnderATurkishDefaultLocale() {
        Locale previous = Locale.getDefault();
        Locale.setDefault(Locale.forLanguageTag("tr-TR"));
        try {
            when(cache.get(anyString())).thenReturn(Optional.of(List.of()));

            service().search("Konak Pier", 5, new GeocodeNear(38.4189, 27.1287), SIGNED_IN);

            verify(cache).get("geo:v4:tr:tr:near:38.4,27.1:5:konak pier");
        } finally {
            Locale.setDefault(previous);
        }
    }

    @Test
    void pointsJustEitherSideOfZeroShareOneCacheEntry() {
        when(cache.get(anyString())).thenReturn(Optional.of(List.of()));

        service().search("Null Island", 5, new GeocodeNear(-0.04, -0.04), SIGNED_IN);
        service().search("Null Island", 5, new GeocodeNear(0.04, 0.04), SIGNED_IN);

        verify(cache, times(2)).get("geo:v4:tr:tr:near:0.0,0.0:5:null island");
    }

    // --- searches without an account (SA-2) ---

    @Test
    void anAnonymousSearchAsksTheProviderOnlyWithAPlaceOfItsShare() {
        when(cache.get(anyString())).thenReturn(Optional.empty());
        when(provider.search(anyString(), anyInt(), isNull())).thenReturn(List.of(sample()));
        when(anonymousShare.take()).thenReturn(false, true);

        assertThat(service().search("Konak Pier", 5, null, ANONYMOUS)).isEqualTo(GeocodeSearchOutcome.unanswered());
        verifyNoInteractions(provider);
        verify(cache, never()).put(anyString(), anyList(), any());

        assertThat(service().search("Konak Pier", 5, null, ANONYMOUS))
                .isEqualTo(GeocodeSearchOutcome.answered(List.of(sample())));
        verify(cache).put(anyString(), eq(List.of(sample())), eq(ANONYMOUS));
    }

    @Test
    void anAnswerFromTheCacheCostsAnAnonymousSearchNothing() {
        when(cache.get(anyString())).thenReturn(Optional.of(List.of(sample())));

        assertThat(service().search("Konak Pier", 5, null, ANONYMOUS).results()).containsExactly(sample());

        verifyNoInteractions(anonymousShare);
    }

    @Test
    void aSignedInSearchDoesNotTouchTheShareOfAnonymousOnes() {
        when(cache.get(anyString())).thenReturn(Optional.empty());

        service().search("Konak Pier", 5, null, SIGNED_IN);

        verify(provider).search("Konak Pier", 5, null);
        verifyNoInteractions(anonymousShare);
    }

    // --- the share of an account ---

    @Test
    void aSearchBeyondTheShareOfTheAccountDoesNotReachTheProvider() {
        when(cache.get(anyString())).thenReturn(Optional.empty());
        when(accountShare.take(eq(ACCOUNT), anyLong())).thenReturn(false);

        assertThat(service().search("Konak Pier", 5, null, SIGNED_IN)).isEqualTo(GeocodeSearchOutcome.unanswered());

        verifyNoInteractions(provider);
        verify(cache, never()).put(anyString(), anyList(), any());
    }

    @Test
    void neitherAnAnswerFromTheCacheNorAVisitorUsesTheShareOfAnAccount() {
        when(cache.get(anyString())).thenReturn(Optional.of(List.of(sample()))).thenReturn(Optional.empty());
        when(anonymousShare.take()).thenReturn(true);

        assertThat(service().search("Konak Pier", 5, null, SIGNED_IN).results()).containsExactly(sample());
        service().search("Konak Pier", 5, null, ANONYMOUS);

        verify(provider).search("Konak Pier", 5, null);
        verifyNoInteractions(accountShare);
    }

    /** So a newer search can take the place of an older one, and never of itself. */
    @Test
    void bothRequestsOfASearchCarryItsNumberAndANewerSearchHasAHigherOne() {
        when(cache.get(anyString())).thenReturn(Optional.empty());
        when(provider.search(anyString(), anyInt(), isNull())).thenReturn(List.of());
        GeocodingService service = service();

        service.search("Alsncak", 5, null, SIGNED_IN);
        service.search("nowhere place", 5, null, SIGNED_IN);

        ArgumentCaptor<Long> numbers = ArgumentCaptor.forClass(Long.class);
        verify(accountShare, times(3)).take(eq(ACCOUNT), numbers.capture());
        assertThat(numbers.getAllValues().get(1)).isEqualTo(numbers.getAllValues().get(0));
        assertThat(numbers.getAllValues().get(2)).isGreaterThan(numbers.getAllValues().get(1));
    }

    // --- own car parks (DQ-5) and slips in the name of a place (DQ-9) ---

    private static final GeocodeResult CAR_PARK = new GeocodeResult("car-park:1", "Eski Salı Pazarı, Kadıköy, İstanbul",
            "Eski Salı Pazarı", "Kadıköy, İstanbul", 40.9901, 29.0290, "İstanbul", new UUID(0, 1));

    private static GeocodeResult place(String id, String name, double lat, double lng) {
        return new GeocodeResult(id, name + ", İstanbul", name, "İstanbul", lat, lng);
    }

    @Test
    void carParksComeFirstAndPlacesFillTheRest() {
        List<GeocodeResult> places = List.of(
                place("1", "Salı Pazarı", 40.99, 29.03), place("2", "Tarihi Salı Pazarı", 40.98, 29.04),
                place("3", "Eski Pazar", 41.01, 29.02));
        when(carParkNames.find("Eski Salı Pazarı", null, SIGNED_IN)).thenReturn(new Found(List.of(CAR_PARK), false));
        when(cache.get(anyString())).thenReturn(Optional.empty());
        when(provider.search("Eski Salı Pazarı", 3, null)).thenReturn(places);

        GeocodeSearchOutcome outcome = service().search(" Eski Salı Pazarı", 3, null, SIGNED_IN);

        assertThat(outcome).isEqualTo(
                GeocodeSearchOutcome.answered(List.of(CAR_PARK, places.get(0), places.get(1))));
        verify(cache).put(anyString(), eq(places), eq(SIGNED_IN));
    }

    @Test
    void theWholeNameOfACarParkIsAnsweredWithoutTheProvider() {
        when(carParkNames.find(any(), any(), any())).thenReturn(new Found(List.of(CAR_PARK), true));

        assertThat(service().search("Eski Salı Pazarı Otoparkı", 5, new GeocodeNear(40.99, 29.03), ANONYMOUS))
                .isEqualTo(GeocodeSearchOutcome.answered(List.of(CAR_PARK)));

        verifyNoInteractions(provider, cache, anonymousShare);
    }

    @Test
    void carParksAreListedWhileThePlacesAreNotAnswered() {
        when(carParkNames.find(any(), any(), any())).thenReturn(new Found(List.of(CAR_PARK), false));
        when(cache.get(anyString())).thenReturn(Optional.empty());
        when(provider.search(anyString(), anyInt(), isNull())).thenThrow(new GeocodingUnavailableException("down", null));
        GeocodeSearchOutcome carParksOnly = new GeocodeSearchOutcome(List.of(CAR_PARK), true);

        assertThat(service().search("Eski Salı Pazarı", 5, null, SIGNED_IN)).isEqualTo(carParksOnly);
        assertThat(service().search("Eski Salı Pazarı", 5, null, ANONYMOUS)).isEqualTo(carParksOnly);
        when(accountShare.take(any(), anyLong())).thenReturn(false);
        assertThat(service().search("Eski Salı Pazarı", 5, null, SIGNED_IN)).isEqualTo(carParksOnly);
        verify(cache, never()).put(anyString(), anyList(), any());
    }

    /** The provider knows some of the car parks too, with the name of who runs them in front. */
    @Test
    void aCarParkThatTheProviderKnowsTooIsListedOnce() {
        GeocodeResult same = place("1", "İspark Eski Salı Pazarı Otoparkı", 40.9905, 29.0292);
        GeocodeResult nameless = place("2", "Otopark", 40.9899, 29.0288);
        GeocodeResult market = place("3", "Eski Salı Pazarı", 40.9902, 29.0291);
        GeocodeResult elsewhere = place("4", "Eski Salı Pazarı Otoparkı", 40.9801, 29.0290);
        when(carParkNames.find(any(), any(), any())).thenReturn(new Found(List.of(CAR_PARK), false));
        when(cache.get(anyString())).thenReturn(Optional.of(List.of(same, nameless, market, elsewhere)));

        assertThat(service().search("Eski Salı Pazarı", 5, null, SIGNED_IN).results())
                .containsExactly(CAR_PARK, market, elsewhere);
    }

    @Test
    void aSlipInTheNameOfAQuarterIsAskedAgainPutRight() {
        when(cache.get(anyString())).thenReturn(Optional.empty());
        when(provider.search("Alsncak", 5, null)).thenReturn(List.of());
        when(provider.search("Alsancak", 5, null)).thenReturn(List.of(sample()));

        assertThat(service().search("Alsncak", 5, null, SIGNED_IN))
                .isEqualTo(GeocodeSearchOutcome.answered(List.of(sample())));

        verify(cache).put("geo:v4:tr:tr:5:alsncak", List.of(), SIGNED_IN);
        verify(cache).put("geo:v4:tr:tr:5:alsancak", List.of(sample()), SIGNED_IN);
    }

    @Test
    void askedAgainOnlyWhenNothingWasFoundAndSomethingElseIsMeant() {
        when(cache.get(anyString())).thenReturn(Optional.empty());
        when(provider.search(anyString(), anyInt(), isNull())).thenReturn(List.of());

        assertThat(service().search("nowhere place", 5, null, SIGNED_IN).results()).isEmpty();
        verify(provider, times(1)).search(anyString(), anyInt(), isNull());

        when(carParkNames.find(any(), any(), any())).thenReturn(new Found(List.of(CAR_PARK), false));
        assertThat(service().search("Kadıköt pazarı", 5, null, SIGNED_IN).results()).containsExactly(CAR_PARK);
        verify(provider, times(2)).search(anyString(), anyInt(), isNull());
    }

    @Test
    void notAskedAgainWhenSomethingWasFoundOrNobodyAnswered() {
        GeocodeResult shop = place("1", "Alsncak Büfe", 38.43, 27.14);
        when(cache.get(anyString())).thenReturn(Optional.empty());
        when(provider.search("Alsncak", 5, null)).thenReturn(List.of(shop))
                .thenThrow(new GeocodingUnavailableException("down", null));

        assertThat(service().search("Alsncak", 5, null, SIGNED_IN))
                .isEqualTo(GeocodeSearchOutcome.answered(List.of(shop)));
        assertThat(service().search("Alsncak", 5, null, SIGNED_IN)).isEqualTo(GeocodeSearchOutcome.unanswered());
        verify(provider, never()).search("Alsancak", 5, null);
    }

    /** Each call would cost the whole time limit of a Redis that takes the connection and never answers. */
    @Test
    void aCacheThatDoesNotAnswerIsWaitedForOnceASearch() {
        when(cache.get(anyString())).thenThrow(new GeocodingCacheUnavailableException("silent", null))
                .thenReturn(Optional.of(List.of()));
        when(provider.search("Taksm", 5, null)).thenReturn(List.of());
        when(provider.search("Taksim", 5, null)).thenReturn(List.of(sample()));

        assertThat(service().search("Taksm", 5, null, SIGNED_IN))
                .isEqualTo(GeocodeSearchOutcome.answered(List.of(sample())));

        verify(cache, times(1)).get(anyString());
        verify(cache, never()).put(anyString(), anyList(), any());
    }

    @Test
    void aCacheThatFallsSilentAfterItsAnswerIsWaitedForOnceToo() {
        when(cache.get(anyString())).thenReturn(Optional.empty());
        doThrow(new GeocodingCacheUnavailableException("silent", null)).when(cache).put(anyString(), anyList(), any());
        when(provider.search("Taksm", 5, null)).thenReturn(List.of());
        when(provider.search("Taksim", 5, null)).thenReturn(List.of(sample()));

        assertThat(service().search("Taksm", 5, null, SIGNED_IN))
                .isEqualTo(GeocodeSearchOutcome.answered(List.of(sample())));

        verify(cache, times(1)).get(anyString());
        verify(cache, times(1)).put(anyString(), anyList(), any());
    }

    @Test
    void theNextSearchAsksTheCacheAgain() {
        when(cache.get(anyString())).thenThrow(new GeocodingCacheUnavailableException("silent", null))
                .thenReturn(Optional.empty());
        when(provider.search("Konak Pier", 5, null)).thenReturn(List.of(sample()));
        GeocodingService service = service();
        service.search("Konak Pier", 5, null, SIGNED_IN);

        service.search("Konak Pier", 5, null, SIGNED_IN);

        verify(cache, times(2)).get(anyString());
        verify(cache, times(1)).put(anyString(), eq(List.of(sample())), eq(SIGNED_IN));
    }

    /** The second question costs a visitor another place of the share; the first one is in the cache by then. */
    @Test
    void aVisitorsNextTryGoesOnWhereTheShareRanOut() {
        Map<String, List<GeocodeResult>> stored = new HashMap<>();
        when(cache.get(anyString())).thenAnswer(call -> Optional.ofNullable(stored.get(call.<String>getArgument(0))));
        doAnswer(call -> stored.put(call.getArgument(0), call.getArgument(1)))
                .when(cache).put(anyString(), anyList(), any());
        when(provider.search("Taksm", 5, null)).thenReturn(List.of());
        when(provider.search("Taksim", 5, null)).thenReturn(List.of(sample()));
        when(anonymousShare.take()).thenReturn(true, false, true);

        assertThat(service().search("Taksm", 5, null, ANONYMOUS)).isEqualTo(GeocodeSearchOutcome.unanswered());
        assertThat(service().search("Taksm", 5, null, ANONYMOUS))
                .isEqualTo(GeocodeSearchOutcome.answered(List.of(sample())));

        verify(anonymousShare, times(3)).take();
        verify(provider, times(1)).search("Taksm", 5, null);
    }
}
