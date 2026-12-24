package com.parkio.parking.application.geocoding;

import static com.parkio.parking.application.geocoding.GeocodeCaller.ANONYMOUS;
import static com.parkio.parking.application.geocoding.GeocodeCaller.SIGNED_IN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.port.AnonymousSearchShare;
import com.parkio.parking.application.port.GeocodingCache;
import com.parkio.parking.application.port.GeocodingProvider;
import com.parkio.parking.infrastructure.config.GeocodingProperties;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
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

    @Mock
    private GeocodingProvider provider;

    @Mock
    private GeocodingCache cache;

    @Mock
    private AnonymousSearchShare anonymousShare;

    private GeocodingService service() {
        return new GeocodingService(provider, cache, anonymousShare, new GeocodingProperties());
    }

    private GeocodingService service(String countryCodes, String language) {
        GeocodingProperties properties = new GeocodingProperties();
        properties.getProvider().setCountryCodes(countryCodes);
        properties.getProvider().setLanguage(language);
        return new GeocodingService(provider, cache, anonymousShare, properties);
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
}
