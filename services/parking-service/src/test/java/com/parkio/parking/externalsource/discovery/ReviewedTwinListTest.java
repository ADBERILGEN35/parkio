package com.parkio.parking.externalsource.discovery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class ReviewedTwinListTest {

    @Test
    void theNineCarParksOfIzumStandForTenRowsOfTheCityLists() {
        assertThat(ReviewedTwinList.pairs()).hasSize(10);
        assertThat(ReviewedTwinList.pairs().stream().map(ReviewedTwinList.Pair::izumId).distinct()).hasSize(9);
    }

    /** A pair whose name is not in the list any more would leave out nothing, and nobody would notice. */
    @Test
    void everyPairNamesARowOfTheCityListsAsTheyWriteIt() throws IOException {
        List<String> listed;
        try (InputStream in = getClass().getResourceAsStream("/fixtures/municipal/izelman/display-names.txt")) {
            listed = new String(in.readAllBytes(), StandardCharsets.UTF_8).lines()
                    .map(line -> line.split(" \\| ", -1))
                    .filter(cells -> cells.length > 1)
                    .map(cells -> cells[0] + " | " + cells[1])
                    .toList();
        }
        assertThat(ReviewedTwinList.pairs())
                .extracting(pair -> pair.izelmanSourceKey() + " | " + pair.izelmanName())
                .isSubsetOf(listed);
    }

    @ParameterizedTest
    @ValueSource(strings = {
        "CPS-1 | izelman-closed-parking-facilities | KONAK KATLI",
        "CPS-1 | izelman-closed-parking-facilities | KONAK KATLI | ",
        "CPS-1 | osm-geofabrik-turkey | KONAK KATLI | the same place",
        "CPS-1 | izelman-closed-parking-facilities | KONAK KATLI | one\n"
                + "CPS-2 | izelman-closed-parking-facilities | KONAK KATLI | two"
    })
    void aPairWithoutAReasonOrWithAnUnknownListOrTwiceIsRefused(String text) {
        assertThatThrownBy(() -> ReviewedTwinList.parse(text)).isInstanceOf(IllegalStateException.class);
    }
}
