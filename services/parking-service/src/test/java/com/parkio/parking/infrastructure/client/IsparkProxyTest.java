package com.parkio.parking.infrastructure.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.parkio.parking.externalsource.MunicipalSourceFailureCategory;
import com.parkio.parking.externalsource.MunicipalSourceFailureClassifier;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import com.sun.net.httpserver.HttpServer;
import com.sun.net.httpserver.HttpsConfigurator;
import com.sun.net.httpserver.HttpsServer;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import java.util.stream.Stream;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManagerFactory;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.web.client.ResourceAccessException;

/**
 * #523: the optional CONNECT proxy of the İSPARK source. The feed stub speaks HTTPS with a certificate for
 * {@code localhost} only, and the proxy stub records what it can see of each connection.
 */
class IsparkProxyTest {

    private static final char[] PASSWORD = "changeit".toCharArray();
    private static final String TUNNEL_OPEN = "HTTP/1.1 200 Connection established\r\n\r\n";

    @TempDir
    static Path directory;

    private static SSLContext tls;

    private final AtomicInteger feedHits = new AtomicInteger();
    private SSLSocketFactory originalSocketFactory;
    private HttpsServer feed;
    private ConnectProxy proxy;

    @BeforeAll
    static void createCertificate() throws Exception {
        Path store = directory.resolve("feed.p12");
        Process keytool = new ProcessBuilder(
                Path.of(System.getProperty("java.home"), "bin", "keytool").toString(),
                "-genkeypair", "-alias", "feed", "-keyalg", "EC", "-dname", "CN=localhost",
                "-ext", "san=dns:localhost", "-validity", "2", "-storetype", "PKCS12",
                "-keystore", store.toString(), "-storepass", new String(PASSWORD))
                .redirectErrorStream(true)
                .redirectOutput(directory.resolve("keytool.log").toFile())
                .start();
        assertThat(keytool.waitFor(60, TimeUnit.SECONDS)).as("keytool finished").isTrue();
        assertThat(keytool.exitValue()).as("keytool exit code").isZero();

        KeyStore keys = KeyStore.getInstance("PKCS12");
        try (InputStream in = Files.newInputStream(store)) {
            keys.load(in, PASSWORD);
        }
        KeyManagerFactory keyManagers = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        keyManagers.init(keys, PASSWORD);
        KeyStore trusted = KeyStore.getInstance("PKCS12");
        trusted.load(null, null);
        trusted.setCertificateEntry("feed", keys.getCertificate("feed"));
        TrustManagerFactory trustManagers =
                TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        trustManagers.init(trusted);
        tls = SSLContext.getInstance("TLS");
        tls.init(keyManagers.getKeyManagers(), trustManagers.getTrustManagers(), null);
    }

    @BeforeEach
    void start() throws Exception {
        originalSocketFactory = HttpsURLConnection.getDefaultSSLSocketFactory();
        HttpsURLConnection.setDefaultSSLSocketFactory(tls.getSocketFactory());
        feed = HttpsServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        feed.setHttpsConfigurator(new HttpsConfigurator(tls));
        answer(feed, feedHits);
        proxy = new ConnectProxy(TUNNEL_OPEN);
    }

    @AfterEach
    void stop() throws Exception {
        HttpsURLConnection.setDefaultSSLSocketFactory(originalSocketFactory);
        feed.stop(0);
        proxy.close();
    }

    @Test
    void withoutAProxyHostTheClientConnectsDirectly() {
        assertThat(client("localhost", "", proxy.port()).fetch().isArray()).isTrue();

        assertThat(feedHits).hasValue(1);
        assertThat(proxy.requests).isEmpty();
    }

    @Test
    void withAProxyTheProxySeesOnlyTheConnectRequestAndTlsBytes() {
        assertThat(client("localhost", "127.0.0.1", proxy.port()).fetch().isArray()).isTrue();

        assertThat(feedHits).hasValue(1);
        assertThat(proxy.requests).singleElement().asString()
                .startsWith("CONNECT localhost:" + feed.getAddress().getPort() + " HTTP/1.1\r\n")
                .doesNotContain("/ispark/Park")
                .doesNotContainIgnoringCase("authorization");
        byte[] tunnelled = proxy.fromClient.toByteArray();
        assertThat(tunnelled[0]).as("TLS handshake record").isEqualTo((byte) 0x16);
        assertThat(new String(tunnelled, StandardCharsets.ISO_8859_1)).doesNotContain("/ispark/Park");
    }

    @Test
    void anUntrustedCertificateIsRefusedThroughTheProxy() {
        HttpsURLConnection.setDefaultSSLSocketFactory(originalSocketFactory);

        assertFails(client("localhost", "127.0.0.1", proxy.port()), MunicipalSourceFailureCategory.TLS_FAILURE);
        assertThat(proxy.requests).isNotEmpty();
    }

    @Test
    void aCertificateForAnotherHostIsRefusedThroughTheProxy() {
        assertFails(client("127.0.0.1", "127.0.0.1", proxy.port()), MunicipalSourceFailureCategory.TLS_FAILURE);
        assertThat(proxy.requests).isNotEmpty();
    }

    /**
     * A proxy that is down never makes the client go to the feed directly, and the failure is classified
     * as a connection failure. How the operating system reports a dead proxy port varies: a refused port
     * is a {@code ConnectException}; a reset is a {@code SocketException} saying "Connection reset"
     * (Windows) or, on Linux, mostly "Unexpected end of file from server"; a full backlog is a refusal
     * (Windows) or a connect time-out (Linux), or a read time-out when the handshake still completes. On
     * failure the message shows the exception chain.
     */
    @ParameterizedTest(name = "{0}")
    @EnumSource(DeadProxy.class)
    void aStoppedProxyFailsTheFetchWithoutADirectConnection(DeadProxy dead) throws Exception {
        try (DeadProxy.Port port = dead.open()) {
            Throwable failure = catchThrowable(client("localhost", "127.0.0.1", port.number())::fetch);

            assertThat(failure).as(chainOf(failure)).isInstanceOf(ResourceAccessException.class);
            assertThat(MunicipalSourceFailureClassifier.classify(failure)).as(chainOf(failure)).isIn(dead.categories);
            assertThat(feedHits).as("requests that reached the feed").hasValue(0);
        }
    }

    private static String chainOf(Throwable failure) {
        StringBuilder chain = new StringBuilder("exception chain:");
        for (Throwable node = failure; node != null; node = node.getCause()) {
            chain.append(" <- ").append(node.getClass().getName()).append(": ").append(node.getMessage());
        }
        return chain.toString();
    }

    /** Ways a proxy port can be dead. Each holds its port until closed, so no other listener can take it. */
    enum DeadProxy {
        /** Bound but never listening: the port refuses connections. */
        REFUSING(MunicipalSourceFailureCategory.CONNECTION_REFUSED) {
            @Override
            Port open() throws IOException {
                Socket bound = new Socket();
                bound.bind(new InetSocketAddress("127.0.0.1", 0));
                return new Port(bound.getLocalPort(), List.of(bound));
            }
        },
        /** Accepts each connection and resets it at once. */
        RESETTING(MunicipalSourceFailureCategory.CONNECTION_REFUSED) {
            @Override
            Port open() throws IOException {
                ServerSocket listener = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
                Thread thread = new Thread(() -> {
                    while (true) {
                        try (Socket accepted = listener.accept()) {
                            accepted.setSoLinger(true, 0);
                        } catch (IOException closed) {
                            return;
                        }
                    }
                });
                thread.setDaemon(true);
                thread.start();
                return new Port(listener.getLocalPort(), List.of(listener));
            }
        },
        /**
         * Listening with a full backlog and never accepting. Depending on the operating system a new
         * connection is refused (Windows) or left unanswered until the connect time-out (Linux).
         */
        FULL(MunicipalSourceFailureCategory.CONNECTION_REFUSED,
                MunicipalSourceFailureCategory.CONNECT_TIMEOUT,
                MunicipalSourceFailureCategory.READ_TIMEOUT) {
            @Override
            Port open() throws IOException {
                ServerSocket listener = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
                List<Closeable> held = new ArrayList<>(List.of(listener));
                for (int i = 0; i < 64; i++) {
                    Socket filler = new Socket();
                    held.add(filler);
                    try {
                        filler.connect(listener.getLocalSocketAddress(), 200);
                    } catch (IOException backlogFull) {
                        return new Port(listener.getLocalPort(), held);
                    }
                }
                for (Closeable closeable : held) {
                    closeable.close();
                }
                // Not a pass: the scenario cannot be built here, so the case is reported as aborted.
                assumeTrue(false, "this host accepted 64 connections into a listener with a backlog of 1, so a "
                        + "full-backlog proxy port cannot be built here");
                throw new AssertionError("unreachable");
            }
        };

        /** The failure categories a fetch through this dead port may be classified as. */
        final Set<MunicipalSourceFailureCategory> categories;

        DeadProxy(MunicipalSourceFailureCategory... categories) {
            this.categories = Set.of(categories);
        }

        abstract Port open() throws IOException;

        record Port(int number, List<? extends Closeable> held) implements AutoCloseable {
            @Override
            public void close() throws IOException {
                for (Closeable closeable : held) {
                    closeable.close();
                }
            }
        }
    }

    @Test
    void aProxyThatDropsConnectionsIsAConnectTimeout() throws Exception {
        String unroutable = "192.0.2.1"; // TEST-NET-1, RFC 5737
        try (Socket socket = new Socket()) {
            assumeTrue(catchThrowable(() -> socket.connect(new InetSocketAddress(unroutable, 3128), 500))
                    instanceof SocketTimeoutException, "this network answers for TEST-NET-1");
        }

        assertFails(client("localhost", unroutable, 3128), MunicipalSourceFailureCategory.CONNECT_TIMEOUT);
    }

    @Test
    void aProxyThatNeverAnswersIsAReadTimeout() throws Exception {
        proxy.close();
        proxy = new ConnectProxy(null);

        assertFails(client("localhost", "127.0.0.1", proxy.port()), MunicipalSourceFailureCategory.READ_TIMEOUT);
    }

    /** What a proxy answers when its own connection to İBB fails. It is not the {@code connect_timeout} #827 holds. */
    @Test
    void aProxyThatCannotOpenTheTunnelIsUnknown() throws Exception {
        proxy.close();
        proxy = new ConnectProxy("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n");

        assertFails(client("localhost", "127.0.0.1", proxy.port()), MunicipalSourceFailureCategory.UNKNOWN);
    }

    static Stream<Arguments> otherSources() {
        return MunicipalFeedClientBoundsTest.sources()
                .filter(arguments -> !arguments.get()[0].toString().equals("ispark"));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("otherSources")
    void otherSourcesNeverUseTheIsparkProxy(MunicipalFeedClientBoundsTest.Source source) throws Exception {
        AtomicInteger hits = new AtomicInteger();
        HttpServer plain = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        answer(plain, hits);
        try {
            MunicipalSourceProperties properties = new MunicipalSourceProperties();
            properties.getIspark().setProxyHost("127.0.0.1");
            properties.getIspark().setProxyPort(proxy.port());
            Supplier<Object> fetch =
                    source.client().apply(properties, "http://127.0.0.1:" + plain.getAddress().getPort());

            catchThrowable(fetch::get); // the stub's body does not fit every feed's contract

            assertThat(hits.get()).as("direct requests").isPositive();
            assertThat(proxy.requests).as("proxied requests").isEmpty();
        } finally {
            plain.stop(0);
        }
    }

    /** The sync service handles this exception like any failed run, and nothing reached the feed. */
    private void assertFails(IsparkParkingClient client, MunicipalSourceFailureCategory category) {
        Throwable failure = catchThrowable(client::fetch);

        assertThat(failure).isInstanceOf(ResourceAccessException.class);
        assertThat(MunicipalSourceFailureClassifier.classify(failure)).isEqualTo(category);
        assertThat(feedHits).as("requests that reached the feed").hasValue(0);
    }

    private IsparkParkingClient client(String feedHost, String proxyHost, int proxyPort) {
        MunicipalSourceProperties properties = new MunicipalSourceProperties();
        MunicipalSourceProperties.Ispark ispark = properties.getIspark();
        ispark.setBaseUrl("https://" + feedHost + ":" + feed.getAddress().getPort());
        ispark.setConnectTimeout(Duration.ofSeconds(1));
        ispark.setReadTimeout(Duration.ofSeconds(5));
        ispark.setMaxRetries(0);
        ispark.setProxyHost(proxyHost);
        ispark.setProxyPort(proxyPort);
        return new IsparkParkingClient(Jackson2RestClientBuilder.builder(), properties);
    }

    private static void answer(HttpServer server, AtomicInteger hits) {
        server.createContext("/", exchange -> {
            hits.incrementAndGet();
            byte[] body = "[{\"parkID\":1}]".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
    }

    /** Answers each CONNECT with {@code reply} (null: never), and relays bytes after a 200. */
    private static final class ConnectProxy implements AutoCloseable {
        final List<String> requests = new CopyOnWriteArrayList<>();
        final ByteArrayOutputStream fromClient = new ByteArrayOutputStream();
        private final List<Socket> sockets = new CopyOnWriteArrayList<>();
        private final ServerSocket listener = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
        private final String reply;

        ConnectProxy(String reply) throws IOException {
            this.reply = reply;
            run(() -> {
                while (true) {
                    Socket client = listener.accept();
                    sockets.add(client);
                    run(() -> serve(client));
                }
            });
        }

        int port() {
            return listener.getLocalPort();
        }

        private void serve(Socket client) throws IOException {
            StringBuilder request = new StringBuilder();
            while (request.indexOf("\r\n\r\n") < 0) {
                int next = client.getInputStream().read();
                if (next < 0) {
                    return;
                }
                request.append((char) next);
            }
            requests.add(request.toString());
            if (reply == null) {
                return;
            }
            client.getOutputStream().write(reply.getBytes(StandardCharsets.US_ASCII));
            if (!reply.equals(TUNNEL_OPEN)) {
                client.close();
                return;
            }
            String authority = request.substring("CONNECT ".length(), request.indexOf(" HTTP/"));
            Socket upstream = new Socket("127.0.0.1",
                    Integer.parseInt(authority.substring(authority.lastIndexOf(':') + 1)));
            sockets.add(upstream);
            run(() -> relay(upstream, client, OutputStream.nullOutputStream()));
            relay(client, upstream, fromClient);
        }

        private static void relay(Socket from, Socket to, OutputStream copy) throws IOException {
            try (from; to) {
                byte[] buffer = new byte[8192];
                for (int count; (count = from.getInputStream().read(buffer)) > 0; ) {
                    copy.write(buffer, 0, count);
                    to.getOutputStream().write(buffer, 0, count);
                }
            }
        }

        private interface Task {
            void run() throws IOException;
        }

        private static void run(Task task) {
            Thread thread = new Thread(() -> {
                try {
                    task.run();
                } catch (IOException closed) {
                    // the test ended or a peer closed the connection
                }
            });
            thread.setDaemon(true);
            thread.start();
        }

        @Override
        public void close() throws IOException {
            listener.close();
            for (Socket socket : sockets) {
                socket.close();
            }
        }
    }
}
