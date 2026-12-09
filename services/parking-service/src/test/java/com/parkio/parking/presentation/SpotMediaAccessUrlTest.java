package com.parkio.parking.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.reset;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.jayway.jsonpath.JsonPath;
import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.application.port.MediaAccessPort;
import com.parkio.parking.application.port.MediaReadinessPort;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.zaxxer.hikari.HikariDataSource;
import com.zaxxer.hikari.HikariPoolMXBean;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * HTTP-contract tests for {@code GET /api/v1/parking/spots/{spotId}/media-access-url}:
 * any authenticated user gets a signed URL for a visible spot, hidden/filled spots
 * answer 404 (no enumeration), a media-service outage degrades to 503, and the
 * response never exposes storage internals.
 */
@SpringBootTest
@AutoConfigureMockMvc
class SpotMediaAccessUrlTest {

    private static final String GATEWAY_SECRET =
            "test-only-parkio-gateway-internal-secret-0123456789";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private DataSource dataSource;

    @Autowired
    private ParkingApplicationService parking;

    @MockitoBean
    private MediaAccessPort mediaAccess;

    // Spot creation now verifies media readiness; mocked here so the helper can seed spots.
    @MockitoBean
    private MediaReadinessPort mediaReadiness;

    @BeforeEach
    void setUp() {
        jdbc.update("DELETE FROM idempotency_records");
        jdbc.update("DELETE FROM parking_spot_verifications");
        jdbc.update("DELETE FROM parking_spot_status_history");
        jdbc.update("DELETE FROM outbox_events");
        jdbc.update("DELETE FROM parking_sessions");
        jdbc.update("DELETE FROM parking_spots");
        reset(mediaAccess, mediaReadiness);
        when(mediaAccess.requestAccessUrl(any(UUID.class), any(UUID.class), any()))
                .thenAnswer(invocation -> new MediaAccessPort.MediaAccessGrant(
                        invocation.getArgument(0),
                        "https://minio.local/signed/" + invocation.getArgument(0) + "?sig=test",
                        Instant.parse("2026-06-09T12:05:00Z"), MediaAccessPort.Variant.ORIGINAL));
    }

    @Test
    void visibleSpotReturnsSignedUrlForNonOwner() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID mediaId = UUID.randomUUID();
        String spotId = createSpot(owner, mediaId);

        MvcResult result = mockMvc.perform(
                        authenticated(get("/api/v1/parking/spots/{spotId}/media-access-url", spotId),
                                UUID.randomUUID()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.spotId").value(spotId))
                .andExpect(jsonPath("$.mediaId").value(mediaId.toString()))
                .andExpect(jsonPath("$.accessUrl").isNotEmpty())
                .andExpect(jsonPath("$.expiresAt").isNotEmpty())
                .andReturn();

        String body = result.getResponse().getContentAsString();
        assertThat(body).doesNotContain("bucket", "objectKey", "object_key", "checksum");
    }

    @Test
    void filledSpotMediaAccessIsNotFound() throws Exception {
        UUID owner = UUID.randomUUID();
        String spotId = createSpot(owner, UUID.randomUUID());
        UUID claimer = UUID.randomUUID();
        mockMvc.perform(authenticated(post("/api/v1/parking/spots/{spotId}/claim", spotId), claimer)
                        .header("Idempotency-Key", UUID.randomUUID().toString()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("FILLED"));

        mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}/media-access-url", spotId),
                        UUID.randomUUID()))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SPOT_NOT_FOUND"));
    }

    @Test
    void ownerStillGetsMediaAccessForOwnFilledSpot() throws Exception {
        UUID owner = UUID.randomUUID();
        String spotId = createSpot(owner, UUID.randomUUID());
        mockMvc.perform(authenticated(post("/api/v1/parking/spots/{spotId}/claim", spotId), UUID.randomUUID())
                        .header("Idempotency-Key", UUID.randomUUID().toString()))
                .andExpect(status().isOk());

        mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}/media-access-url", spotId), owner))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.spotId").value(spotId));
    }

    @Test
    void unknownSpotMediaAccessIsNotFound() throws Exception {
        mockMvc.perform(authenticated(
                        get("/api/v1/parking/spots/{spotId}/media-access-url", UUID.randomUUID()),
                        UUID.randomUUID()))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("SPOT_NOT_FOUND"));
    }

    @Test
    void smallVariantIsAskedForAndTheServedCopyIsNamed() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID mediaId = UUID.randomUUID();
        String spotId = createSpot(owner, mediaId);
        when(mediaAccess.requestAccessUrl(any(UUID.class), any(UUID.class), eq(MediaAccessPort.Variant.SMALL)))
                .thenAnswer(invocation -> new MediaAccessPort.MediaAccessGrant(invocation.getArgument(0),
                        "https://minio.local/signed/small?sig=test", Instant.parse("2026-06-09T12:05:00Z"),
                        MediaAccessPort.Variant.SMALL));

        mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}/media-access-url", spotId)
                                .param("variant", "small"), UUID.randomUUID()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.mediaId").value(mediaId.toString()))
                .andExpect(jsonPath("$.variant").value("small"));

        verify(mediaAccess).requestAccessUrl(eq(mediaId), any(UUID.class), eq(MediaAccessPort.Variant.SMALL));
    }

    @Test
    void withoutAVariantTheOriginalIsAskedForAndNamed() throws Exception {
        UUID owner = UUID.randomUUID();
        UUID mediaId = UUID.randomUUID();
        String spotId = createSpot(owner, mediaId);

        mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}/media-access-url", spotId), owner))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.variant").value("original"));

        verify(mediaAccess).requestAccessUrl(eq(mediaId), eq(owner), eq(MediaAccessPort.Variant.ORIGINAL));
    }

    @Test
    void aSmallRequestServedAsTheOriginalSaysSo() throws Exception {
        UUID owner = UUID.randomUUID();
        String spotId = createSpot(owner, UUID.randomUUID());

        mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}/media-access-url", spotId)
                                .param("variant", "small"), owner))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.variant").value("original"));
    }

    @Test
    void anUnknownVariantIsRefusedBeforeMediaServiceIsAsked() throws Exception {
        UUID owner = UUID.randomUUID();
        String spotId = createSpot(owner, UUID.randomUUID());

        for (String variant : List.of("thumbnail", "SMALL", "Small", " small")) {
            mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}/media-access-url", spotId)
                                    .param("variant", variant), owner))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("INVALID_REQUEST"));
        }

        verify(mediaAccess, never()).requestAccessUrl(any(UUID.class), any(UUID.class), any());
    }

    @Test
    void mediaServiceOutageDegradesToServiceUnavailable() throws Exception {
        UUID owner = UUID.randomUUID();
        String spotId = createSpot(owner, UUID.randomUUID());
        when(mediaAccess.requestAccessUrl(any(UUID.class), any(UUID.class), any()))
                .thenThrow(new ParkingException(ParkingErrorCode.MEDIA_ACCESS_UNAVAILABLE,
                        "Spot photo is temporarily unavailable."));

        mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}/media-access-url", spotId),
                        UUID.randomUUID()))
                .andExpect(status().isServiceUnavailable())
                .andExpect(jsonPath("$.code").value("MEDIA_ACCESS_UNAVAILABLE"));
    }

    @Test
    void stolenMediaIdCannotCreateSpotOrReachSignedUrlPath() throws Exception {
        UUID attacker = UUID.randomUUID();
        UUID victimMediaId = UUID.randomUUID();
        doThrow(new ParkingException(ParkingErrorCode.MEDIA_NOT_READY,
                "The selected photo is not ready yet. Please wait for it to finish processing and try again."))
                .when(mediaReadiness).ensureMediaReady(victimMediaId, attacker);

        mockMvc.perform(authenticated(post("/api/v1/parking/spots"), attacker)
                        .header("Idempotency-Key", UUID.randomUUID().toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "mediaId", victimMediaId,
                                "latitude", 41.0082,
                                "longitude", 28.9784,
                                "description", "stolen photo attempt",
                                "manualLocationEdited", false,
                                "suitableVehicleTypes", new String[]{"SEDAN"},
                                "parkingContext", "STREET_PARKING",
                                "legalStatus", "LEGAL",
                                "violationReasons", new String[0]))))
                .andExpect(status().isUnprocessableEntity())
                .andExpect(jsonPath("$.code").value("MEDIA_NOT_READY"));

        verify(mediaAccess, never()).requestAccessUrl(any(UUID.class), any(UUID.class), any());
    }

    /** A slow media-service must not keep database connections out of the pool. */
    @Test
    void mediaServiceIsAskedOutsideAnyTransaction() throws Exception {
        List<Boolean> inTransaction = new ArrayList<>();
        List<Integer> connectionsHeld = new ArrayList<>();
        doAnswer(invocation -> {
            inTransaction.add(TransactionSynchronizationManager.isActualTransactionActive());
            connectionsHeld.add(connectionsOutOfThePool());
            return null;
        }).when(mediaReadiness).ensureMediaReady(any(UUID.class), any(UUID.class));
        when(mediaAccess.requestAccessUrl(any(UUID.class), any(UUID.class), any())).thenAnswer(invocation -> {
            inTransaction.add(TransactionSynchronizationManager.isActualTransactionActive());
            connectionsHeld.add(connectionsOutOfThePool());
            return new MediaAccessPort.MediaAccessGrant(invocation.getArgument(0),
                    "https://minio.local/signed/" + invocation.getArgument(0) + "?sig=test",
                    Instant.parse("2026-06-09T12:05:00Z"), MediaAccessPort.Variant.ORIGINAL);
        });
        UUID owner = UUID.randomUUID();
        String spotId = createSpot(owner, UUID.randomUUID());

        mockMvc.perform(authenticated(get("/api/v1/parking/spots/{spotId}/media-access-url", spotId), owner))
                .andExpect(status().isOk());

        assertThat(inTransaction).containsExactly(false, false);
        assertThat(connectionsHeld).containsExactly(0, 0);
    }

    /**
     * What the pool has lent out while the request waits. A connection the request holds stays
     * out for the whole call; one a background job borrows comes back, so that is waited out.
     */
    private int connectionsOutOfThePool() throws Exception {
        HikariPoolMXBean pool = dataSource.unwrap(HikariDataSource.class).getHikariPoolMXBean();
        int out = pool.getActiveConnections();
        for (int i = 0; out > 0 && i < 100; i++) {
            Thread.sleep(20);
            out = pool.getActiveConnections();
        }
        return out;
    }

    @Test
    void mediaAccessUrlRequiresUserId() throws Exception {
        mockMvc.perform(get("/api/v1/parking/spots/{spotId}/media-access-url", UUID.randomUUID())
                        .header("X-Gateway-Auth", GATEWAY_SECRET))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("MISSING_USER_ID"));
    }

    private String createSpot(UUID owner, UUID mediaId) throws Exception {
        MvcResult result = mockMvc.perform(authenticated(post("/api/v1/parking/spots"), owner)
                        .header("Idempotency-Key", UUID.randomUUID().toString())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(Map.of(
                                "mediaId", mediaId,
                                "latitude", 41.0082,
                                "longitude", 28.9784,
                                "description", "spot with photo",
                                "manualLocationEdited", false,
                                "suitableVehicleTypes", new String[]{"SEDAN"},
                                "parkingContext", "STREET_PARKING",
                                "legalStatus", "LEGAL",
                                "violationReasons", new String[0]))))
                .andExpect(status().isCreated())
                .andReturn();
        String spotId = JsonPath.read(result.getResponse().getContentAsString(), "$.id");
        parking.applyAiValidationResult(UUID.fromString(spotId), "PASSED", List.of(),
                UUID.randomUUID(), java.time.Instant.now());
        return spotId;
    }

    private MockHttpServletRequestBuilder authenticated(MockHttpServletRequestBuilder request, UUID userId) {
        return request.header("X-Gateway-Auth", GATEWAY_SECRET)
                .header("X-User-Id", userId);
    }
}
