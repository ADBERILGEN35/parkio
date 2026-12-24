package com.parkio.gateway.infrastructure.config;

import io.lettuce.core.resource.Transports;
import io.netty.channel.socket.SocketChannel;
import io.netty.resolver.dns.DnsAddressResolverGroup;
import io.netty.resolver.dns.DnsNameResolverBuilder;
import io.netty.resolver.dns.DnsServerAddressStreamProvider;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.data.redis.autoconfigure.ClientResourcesBuilderCustomizer;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Looks Redis's address up again after a few seconds. Docker's name server lets every address be kept for ten
 * minutes, and Lettuce does: when the Redis container came back with another address, the service kept connecting to
 * the old one for that long. That a name does not exist is never kept: it is so for a moment while a container is
 * replaced.
 *
 * <p>The name servers are the system's, unless a {@link DnsServerAddressStreamProvider} bean names others.
 */
@Configuration
public class RedisDnsCacheConfig {

    private static final int MAX_AGE_SECONDS = 5;

    @Bean
    ClientResourcesBuilderCustomizer redisLooksItsAddressUpAgain(
            ObjectProvider<DnsServerAddressStreamProvider> nameServers) {
        return resources -> {
            // The channel types are those of Lettuce's own resolver; the event loops accept no others.
            DnsNameResolverBuilder dns = new DnsNameResolverBuilder()
                    .datagramChannelType(Transports.datagramChannelClass())
                    .socketChannelType(Transports.socketChannelClass().asSubclass(SocketChannel.class))
                    .ttl(0, MAX_AGE_SECONDS)
                    .negativeTtl(0);
            nameServers.ifAvailable(dns::nameServerProvider);
            resources.addressResolverGroup(new DnsAddressResolverGroup(dns));
        };
    }
}
