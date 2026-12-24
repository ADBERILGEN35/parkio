package com.parkio.gateway.infrastructure.config;

import io.netty.resolver.dns.DnsAddressResolverGroup;
import io.netty.resolver.dns.DnsServerAddressStreamProvider;
import java.time.Duration;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.http.client.autoconfigure.reactive.ClientHttpConnectorBuilderCustomizer;
import org.springframework.boot.http.client.reactive.ReactorClientHttpConnectorBuilder;
import org.springframework.cloud.gateway.config.HttpClientCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import reactor.netty.http.client.HttpClient;

/**
 * Looks the address of a service up again after a few seconds. Docker's name server lets every address be kept for
 * ten minutes, and Reactor Netty does: when a container came back with another address, its routes answered 503 for
 * that long, and so did every signed-in request when it was auth-service or user-service, which the gateway asks for
 * the session epoch and the account status. That a name does not exist is never kept: it is so for a moment while a
 * container is replaced.
 *
 * <p>The name servers are the system's, unless a {@link DnsServerAddressStreamProvider} bean names others.
 */
@Configuration
public class HttpClientDnsCacheConfig {

    private static final Duration MAX_AGE = Duration.ofSeconds(5);

    private final ObjectProvider<DnsServerAddressStreamProvider> nameServers;

    public HttpClientDnsCacheConfig(ObjectProvider<DnsServerAddressStreamProvider> nameServers) {
        this.nameServers = nameServers;
    }

    @Bean
    HttpClientCustomizer routesLookAddressesUpAgain() {
        return this::lookAddressesUpAgain;
    }

    /** Every {@code WebClient} from the auto-configured builder: session epoch, account status and signing keys. */
    @Bean
    ClientHttpConnectorBuilderCustomizer<ReactorClientHttpConnectorBuilder> webClientsLookAddressesUpAgain() {
        return builder -> builder.withHttpClientCustomizer(this::lookAddressesUpAgain);
    }

    private HttpClient lookAddressesUpAgain(HttpClient client) {
        return client.resolver(dns -> {
            dns.cacheMaxTimeToLive(MAX_AGE).cacheNegativeTimeToLive(Duration.ZERO);
            nameServers.ifAvailable(servers -> dns.dnsAddressResolverGroupProvider(
                    builder -> new DnsAddressResolverGroup(builder.nameServerProvider(servers))));
        });
    }
}
