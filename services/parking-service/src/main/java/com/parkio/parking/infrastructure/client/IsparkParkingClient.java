package com.parkio.parking.infrastructure.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.SocketTimeoutException;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;

/**
 * Read-only İSPARK facility list client. Base URL and path come from configuration only
 * (no user-controlled URLs). Does not call ParkDetay (list-only v1 strategy).
 *
 * <p>With {@code proxy-host} set (#523), the HTTPS request goes through an HTTP CONNECT tunnel. TLS, with
 * its certificate and hostname checks, still runs between this client and the İBB host, the same timeouts
 * apply, and a failing proxy never falls back to a direct connection.
 */
@Component
public class IsparkParkingClient {
    private final RestClient client;
    private final MunicipalSourceProperties.Ispark config;

    public IsparkParkingClient(RestClient.Builder builder, MunicipalSourceProperties properties) {
        this.config = properties.getIspark();
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(config.getConnectTimeout());
        factory.setReadTimeout(config.getReadTimeout());
        if (!config.getProxyHost().isEmpty()) {
            // Unresolved, so the proxy's name is looked up per connection, not once at startup.
            factory.setProxy(new Proxy(Proxy.Type.HTTP,
                    InetSocketAddress.createUnresolved(config.getProxyHost(), config.getProxyPort())));
        }
        this.client = builder.baseUrl(config.getBaseUrl())
                .requestFactory(factory)
                .requestInterceptor(BoundedFeedResponses.interceptor(
                        config.getMaxResponseSize(), config.getMaxResponseTime()))
                .defaultHeader(HttpHeaders.USER_AGENT, config.getUserAgent())
                .defaultHeader(HttpHeaders.ACCEPT, MediaType.APPLICATION_JSON_VALUE)
                .build();
    }

    public JsonNode fetch() {
        int attempt = 0;
        while (true) {
            try {
                return client.get().uri(config.getPath()).retrieve().body(JsonNode.class);
            } catch (HttpClientErrorException ex) {
                throw ex;
            } catch (RestClientException ex) {
                if (attempt++ >= config.getMaxRetries() || !transientFailure(ex)) {
                    throw ex;
                }
                try {
                    Thread.sleep(Math.min(1000L, 100L * attempt));
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    throw ex;
                }
            }
        }
    }

    private static boolean transientFailure(RestClientException ex) {
        if (BoundedFeedResponses.exceededLimit(ex)) {
            return false; // CL-F23: a bound violation would only repeat
        }
        if (ex instanceof RestClientResponseException response) {
            return response.getStatusCode().is5xxServerError();
        }
        Throwable cause = ex;
        while (cause != null) {
            if (cause instanceof SocketTimeoutException) {
                return true;
            }
            cause = cause.getCause();
        }
        return true;
    }
}
