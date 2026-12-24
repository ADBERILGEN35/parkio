package com.parkio.parking.presentation;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.parkio.parking.application.MunicipalFacilitySyncService;
import com.parkio.parking.application.OsmImportApplicationService;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import com.parkio.parking.infrastructure.metrics.MunicipalSourceMetrics;
import com.parkio.parking.infrastructure.metrics.OsmImportMetrics;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EmptySource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** Only an administrator starts an import or a synchronisation of the public car parks. */
class MunicipalImportRoleTest {

    private static final String OSM_IMPORT = "/api/v1/parking/municipal/sources/osm-geofabrik-turkey/import";
    private static final String SYNC = "/api/v1/parking/municipal/sources/some-source/sync";

    private final OsmImportApplicationService osmImport = mock(OsmImportApplicationService.class);
    private final MunicipalFacilitySyncService sync = mock(MunicipalFacilitySyncService.class);
    private final MockMvc mvc = mvc();

    @ParameterizedTest
    @EmptySource
    @ValueSource(strings = {"USER", "MODERATOR", "USER,MODERATOR", "ADMINISTRATOR"})
    void refusesEveryOtherRole(String roles) throws Exception {
        mvc.perform(post(OSM_IMPORT).header("X-User-Roles", roles)).andExpect(status().isForbidden());
        mvc.perform(post(SYNC).header("X-User-Roles", roles)).andExpect(status().isForbidden());

        verifyNoInteractions(osmImport, sync);
    }

    @Test
    void refusesARequestWithoutRoles() throws Exception {
        mvc.perform(post(OSM_IMPORT)).andExpect(status().isForbidden());
        mvc.perform(post(SYNC)).andExpect(status().isForbidden());

        verifyNoInteractions(osmImport, sync);
    }

    @ParameterizedTest
    @ValueSource(strings = {"ADMIN", "USER, SUPER_ADMIN"})
    void letsAnAdministratorStartThem(String roles) throws Exception {
        mvc.perform(post(OSM_IMPORT).header("X-User-Roles", roles)).andExpect(status().isOk());
        mvc.perform(post(SYNC).header("X-User-Roles", roles)).andExpect(status().isOk());

        verify(osmImport).importFromConfiguredPath(false);
        verify(sync).sync("some-source");
    }

    private MockMvc mvc() {
        MunicipalSourceProperties properties = new MunicipalSourceProperties();
        properties.getOsm().setImportEnabled(true);
        MunicipalSourceMetrics metrics = mock(MunicipalSourceMetrics.class);
        return MockMvcBuilders.standaloneSetup(
                new OsmImportController(osmImport, mock(OsmImportMetrics.class), metrics, properties),
                new MunicipalManualSyncController(sync, metrics, properties)).build();
    }
}
