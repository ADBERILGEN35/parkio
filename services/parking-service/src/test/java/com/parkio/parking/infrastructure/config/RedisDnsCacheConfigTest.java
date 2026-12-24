package com.parkio.parking.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;

import com.parkio.platform.dns.LoopbackPorts;
import com.parkio.platform.dns.StubDns;
import com.parkio.platform.dns.StubRedis;
import io.netty.resolver.dns.DnsServerAddressStreamProvider;
import io.netty.resolver.dns.SingletonDnsServerAddressStreamProvider;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.data.redis.autoconfigure.DataRedisAutoConfiguration;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.data.redis.core.StringRedisTemplate;

class RedisDnsCacheConfigTest {

    private static final String BEFORE = "127.0.0.1";
    private static final String AFTER = "127.0.0.2";

    /**
     * The Redis container is replaced and comes back with another address, while the name server says that the old
     * one may be kept for ten minutes, as Docker's does.
     */
    @Test
    void theClientFollowsRedisToItsNewAddress() throws Exception {
        int port = LoopbackPorts.freeOn(BEFORE, AFTER);
        try (StubDns dns = new StubDns();
             StubRedis before = new StubRedis(BEFORE, port);
             StubRedis after = new StubRedis(AFTER, port)) {
            dns.answer("redis.test", BEFORE);
            new ApplicationContextRunner()
                    .withConfiguration(AutoConfigurations.of(DataRedisAutoConfiguration.class))
                    .withUserConfiguration(RedisDnsCacheConfig.class)
                    .withBean(DnsServerAddressStreamProvider.class,
                            () -> new SingletonDnsServerAddressStreamProvider(dns.address()))
                    .withPropertyValues("spring.data.redis.host=redis.test", "spring.data.redis.port=" + port,
                            "spring.data.redis.timeout=1s")
                    .run(context -> {
                        StringRedisTemplate redis = context.getBean(StringRedisTemplate.class);
                        assertThat(redis.opsForValue().get("address")).isEqualTo(BEFORE);

                        before.close();
                        dns.answer("redis.test", AFTER);

                        await().atMost(Duration.ofSeconds(20)).ignoreExceptions().untilAsserted(
                                () -> assertThat(redis.opsForValue().get("address")).isEqualTo(AFTER));
                    });
        }
    }
}
