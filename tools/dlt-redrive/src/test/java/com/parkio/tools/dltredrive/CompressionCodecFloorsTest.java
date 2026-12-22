package com.parkio.tools.dltredrive;

import static org.assertj.core.api.Assertions.assertThat;

import java.lang.module.ModuleDescriptor.Version;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.apache.kafka.common.compress.Compression;
import org.apache.kafka.common.record.CompressionType;
import org.apache.kafka.common.record.MemoryRecords;
import org.apache.kafka.common.record.Record;
import org.apache.kafka.common.record.RecordBatch;
import org.apache.kafka.common.record.SimpleRecord;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.EnumSource;

/**
 * kafka-clients 4.2.2 alone resolves lz4-java 1.11.2 and snappy-java 1.1.10.7, which have HIGH findings. This
 * module raises both in its build file. The tests fail when the floors are lost and when a raised codec no
 * longer works with kafka-clients.
 */
class CompressionCodecFloorsTest {

    private static final Pattern JAR_VERSION = Pattern.compile("-java-([0-9.]+)[.]jar$");

    @ParameterizedTest
    @CsvSource({"net.jpountz.lz4.LZ4Factory, 1.11.4", "org.xerial.snappy.Snappy, 1.1.10.9"})
    void theResolvedCodecIsAFixedRelease(Class<?> codec, String firstFixedRelease) throws Exception {
        Path jar = Path.of(codec.getProtectionDomain().getCodeSource().getLocation().toURI());
        Matcher version = JAR_VERSION.matcher(jar.getFileName().toString());

        assertThat(version.find()).as("a released codec jar: %s", jar).isTrue();
        assertThat(Version.parse(version.group(1))).isGreaterThanOrEqualTo(Version.parse(firstFixedRelease));
    }

    @ParameterizedTest
    @EnumSource(value = CompressionType.class, names = {"LZ4", "SNAPPY"})
    void compressedRecordBatchesRoundTrip(CompressionType type) {
        byte[] value = "parkio redrive ".repeat(64).getBytes(StandardCharsets.UTF_8);

        MemoryRecords records = MemoryRecords.withRecords(
                Compression.of(type).build(), new SimpleRecord(value), new SimpleRecord(value));

        for (RecordBatch batch : records.batches()) {
            assertThat(batch.compressionType()).isEqualTo(type);
        }
        assertThat(records.records()).hasSize(2).allSatisfy(received -> assertThat(valueOf(received)).isEqualTo(value));
    }

    private static byte[] valueOf(Record received) {
        byte[] value = new byte[received.valueSize()];
        received.value().get(value);
        return value;
    }
}
