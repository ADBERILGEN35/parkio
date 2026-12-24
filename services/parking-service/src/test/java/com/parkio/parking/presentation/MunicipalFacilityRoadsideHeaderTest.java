package com.parkio.parking.presentation;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.parking.application.MunicipalFacilityQueryService;
import com.parkio.parking.application.MunicipalTwins;
import com.parkio.parking.application.RegistryPublicationService;
import java.time.Clock;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * Every answer of the facilities nearby list says whether the roadside nearby list is published, so
 * clients ask for roadside parking only where it exists instead of collecting a 404 per tab.
 * {@code true} exactly when the roadside endpoint is there: all three publication switches on.
 * {@link RoadsidePublishedHeaderFilter} sets it; the answers it puts the header on before any handler
 * runs are pinned over the whole filter chain in {@link RoadsidePublishedHeaderHttpTest}.
 */
class MunicipalFacilityRoadsideHeaderTest {

    private static final String HEADER = "X-Parkio-Roadside-Published";

    @ParameterizedTest(name = "municipal={0} izelman={1} roadside={2} -> {3}")
    @CsvSource({
            "true,  true,  true,  true",
            "true,  true,  false, false",
            "true,  false, true,  false",
            "false, true,  true,  false",
            "true,  false, false, false",
            "false, true,  false, false",
            "false, false, true,  false",
            "false, false, false, false",
            "TRUE,  True,  true,  true",
            "true,  true,  ,      false"
    })
    void nearbyAnswerSaysWhetherRoadsideNearbyIsPublished(
            String municipal, String izelman, String roadside, boolean published) {
        runner(municipal, izelman, roadside).run(context -> {
            assertThat(context).hasNotFailed();
            assertThat(context.getBeanNamesForType(RoadsideParkingController.class)).hasSize(published ? 1 : 0);
            MockMvc mvc = MockMvcBuilders.standaloneSetup(context.getBean(MunicipalFacilityController.class))
                    .addFilters(context.getBean(RoadsidePublishedHeaderFilter.class))
                    .build();

            mvc.perform(get("/api/v1/parking/facilities/nearby").param("lat", "38.42").param("lng", "27.14"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$").isArray())
                    .andExpect(header().string(HEADER, String.valueOf(published)));
        });
    }

    @ParameterizedTest(name = "roadside published={0}")
    @CsvSource({"true", "false"})
    void aRefusedNearbyQueryCarriesTheHeaderToo(boolean published) {
        runner("true", "true", String.valueOf(published)).run(context -> {
            MunicipalFacilityQueryService service = context.getBean(MunicipalFacilityQueryService.class);
            when(service.nearby(anyDouble(), anyDouble(), anyInt(), anyInt()))
                    .thenThrow(new IllegalArgumentException("radiusMeters must be between 1 and 5000"));
            MockMvc mvc = MockMvcBuilders.standaloneSetup(context.getBean(MunicipalFacilityController.class))
                    .addFilters(context.getBean(RoadsidePublishedHeaderFilter.class))
                    .setControllerAdvice(new GlobalExceptionHandler(Clock.systemUTC()))
                    .build();

            mvc.perform(get("/api/v1/parking/facilities/nearby")
                            .param("lat", "38.42").param("lng", "27.14").param("radiusMeters", "0"))
                    .andExpect(status().isBadRequest())
                    .andExpect(header().string(HEADER, String.valueOf(published)));
        });
    }

    private static ApplicationContextRunner runner(String municipal, String izelman, String roadside) {
        ApplicationContextRunner runner = new ApplicationContextRunner()
                .withBean(MunicipalFacilityQueryService.class, () -> mock(MunicipalFacilityQueryService.class))
                .withBean(RegistryPublicationService.class, () -> mock(RegistryPublicationService.class))
                .withBean(JdbcClient.class, () -> mock(JdbcClient.class))
                .withBean(MunicipalTwins.class, () -> mock(MunicipalTwins.class))
                .withUserConfiguration(Controllers.class);
        runner = set(runner, "parkio.municipal.enabled", municipal);
        runner = set(runner, "parkio.municipal.izelman.enabled", izelman);
        return set(runner, "parkio.municipal.izelman.roadside-publication-enabled", roadside);
    }

    private static ApplicationContextRunner set(ApplicationContextRunner runner, String key, String value) {
        return value == null ? runner : runner.withPropertyValues(key + "=" + value);
    }

    @Configuration(proxyBeanMethods = false)
    @Import({MunicipalFacilityController.class, RoadsideParkingController.class,
            RoadsidePublishedHeaderFilter.class})
    static class Controllers {}
}
