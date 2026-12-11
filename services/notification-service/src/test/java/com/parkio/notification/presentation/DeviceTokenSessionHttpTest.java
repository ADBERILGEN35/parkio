package com.parkio.notification.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.notification.application.port.DeviceTokenRepository;
import com.parkio.notification.domain.DeviceToken;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

/**
 * C23 (MAUTH-12): a device-token registration records the sign-in session the gateway names in
 * {@code X-Parkio-Session-Id}, so ending that session stops the device's pushes. It never refuses a registration
 * for the header: released clients send none, and a value that is no session id leaves the token without one.
 * Full stack: real filters, controller, exception handler and H2.
 */
@SpringBootTest
@AutoConfigureMockMvc
class DeviceTokenSessionHttpTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private DeviceTokenRepository deviceTokens;

    @Value("${parkio.gateway.internal-secret}")
    private String gatewaySecret;

    @Test
    void aRegistrationRecordsTheSessionTheGatewayNamesAndARegistrationWithoutOneKeepsIt() throws Exception {
        UUID caller = UUID.randomUUID();
        UUID session = UUID.randomUUID();

        register(caller, "ExponentPushToken[http-session]", session.toString()).andExpect(status().isCreated());
        assertThat(stored(caller, "ExponentPushToken[http-session]").sessionId()).isEqualTo(session);

        register(caller, "ExponentPushToken[http-session]", null).andExpect(status().isCreated());
        assertThat(stored(caller, "ExponentPushToken[http-session]").sessionId()).isEqualTo(session);
    }

    @Test
    void aSessionHeaderThatIsNoSessionIdStillRegistersTheToken() throws Exception {
        UUID caller = UUID.randomUUID();

        register(caller, "ExponentPushToken[http-no-session]", "not-a-session").andExpect(status().isCreated());

        DeviceToken token = stored(caller, "ExponentPushToken[http-no-session]");
        assertThat(token.active()).isTrue();
        assertThat(token.sessionId()).isNull();
    }

    private ResultActions register(UUID caller, String token, String sessionHeader) throws Exception {
        var request = post("/api/v1/notifications/device-token")
                .header("X-Gateway-Auth", gatewaySecret)
                .header("X-User-Id", caller.toString())
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"token\":\"" + token + "\",\"platform\":\"ANDROID\"}");
        if (sessionHeader != null) {
            request.header("X-Parkio-Session-Id", sessionHeader);
        }
        return mockMvc.perform(request);
    }

    private DeviceToken stored(UUID caller, String token) {
        return deviceTokens.findByUserIdAndToken(caller, token).orElseThrow();
    }
}
