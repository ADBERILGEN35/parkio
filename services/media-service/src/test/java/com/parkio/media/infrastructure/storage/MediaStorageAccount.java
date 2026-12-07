package com.parkio.media.infrastructure.storage;

import com.github.dockerjava.api.model.ContainerNetwork;
import java.io.IOException;
import java.io.Reader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.Network;
import org.testcontainers.containers.startupcheck.OneShotStartupCheckStrategy;
import org.testcontainers.utility.DockerImageName;
import org.yaml.snakeyaml.Yaml;

/**
 * media-service's own MinIO account, created in a test's MinIO by the {@code minio-setup} script of
 * {@code docker/docker-compose.yml} itself. An IT that gives the service these keys runs it with the
 * rights it has when deployed (docs/operations/media-storage-account.md).
 */
public final class MediaStorageAccount {

    public static final String ACCESS_KEY = "parkio-media-test";
    public static final String SECRET_KEY = "parkio-test-secret-media";

    private static final DockerImageName MC_IMAGE = DockerImageName.parse(
            // Same publisher digest as CI Compose.
            "ghcr.io/adberilgen35/parkio/mc@sha256:456b1e641897329fc9491f9bc8b31df351d728af9a328bf5653707af62d0d6bf");

    private MediaStorageAccount() {
    }

    /** Runs the script twice: compose starts it again on every {@code up}, so a repeat must succeed. */
    public static void create(GenericContainer<?> minio, String bucket) throws IOException {
        Map<String, String> env = Map.of(
                "MINIO_ROOT_USER", minio.getEnvMap().get("MINIO_ROOT_USER"),
                "MINIO_ROOT_PASSWORD", minio.getEnvMap().get("MINIO_ROOT_PASSWORD"),
                "MINIO_BUCKET", bucket,
                "MINIO_MEDIA_USER", ACCESS_KEY,
                "MINIO_MEDIA_PASSWORD", SECRET_KEY);
        String script = minioSetupScript();
        mc(minio, env, script);
        mc(minio, env, script);
    }

    /** The output of a shell script in the mc image, which reaches the server as {@code minio:9000}. */
    static String mc(GenericContainer<?> minio, Map<String, String> env, String script) {
        try (Network network = Network.newNetwork()) {
            var docker = minio.getDockerClient();
            docker.connectToNetworkCmd().withContainerId(minio.getContainerId()).withNetworkId(network.getId())
                    .withContainerNetwork(new ContainerNetwork().withAliases("minio")).exec();
            try (GenericContainer<?> mc = new GenericContainer<>(MC_IMAGE)) {
                mc.withNetwork(network)
                        .withEnv(env)
                        .withCreateContainerCmdModifier(cmd -> cmd.withEntrypoint("/bin/sh", "-c", script))
                        .withStartupCheckStrategy(new OneShotStartupCheckStrategy())
                        .start();
                return mc.getLogs();
            } finally {
                docker.disconnectFromNetworkCmd().withContainerId(minio.getContainerId())
                        .withNetworkId(network.getId()).exec();
            }
        }
    }

    @SuppressWarnings("unchecked")
    private static String minioSetupScript() throws IOException {
        try (Reader compose = Files.newBufferedReader(Path.of("../../docker/docker-compose.yml"))) {
            Map<String, Map<String, Map<String, Object>>> model = new Yaml().load(compose);
            List<String> entrypoint = (List<String>) model.get("services").get("minio-setup").get("entrypoint");
            return entrypoint.get(2).replace("$$", "$");
        }
    }
}
