package com.parkio.parking.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.test.web.servlet.MockMvc;

/**
 * Writes the OpenAPI document parking-service serves to {@value #DOCUMENT_PATH}. Backend CI runs
 * {@code frontend/scripts/contracts/openapi-comparison.mjs} on it against
 * {@code frontend/contracts/sprint-2.3/parking-openapi-manifest.json}, so drift between this
 * service and the contract the web and mobile clients rely on fails the build (#681). The test
 * task declares the file as an output (build.gradle.kts), so a cached run restores it.
 */
@SpringBootTest
@AutoConfigureMockMvc
class OpenApiDocumentExportTest {

    /** Relative to the Gradle project directory, which is the test task's working directory. */
    static final String DOCUMENT_PATH = "build/openapi/parking-service.json";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Test
    void writesTheServedDocumentForTheContractComparison() throws Exception {
        String json = mockMvc.perform(get("/v3/api-docs"))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString(StandardCharsets.UTF_8);
        JsonNode document = objectMapper.readTree(json);
        assertThat(document.path("openapi").asText()).startsWith("3.");
        assertThat(document.path("paths").path("/api/v1/parking/sessions").isObject()).isTrue();

        Path target = Path.of(DOCUMENT_PATH);
        Files.createDirectories(target.getParent());
        Files.writeString(target, objectMapper.writerWithDefaultPrettyPrinter().writeValueAsString(document)
                + System.lineSeparator());
        assertThat(target).isNotEmptyFile();
    }
}
