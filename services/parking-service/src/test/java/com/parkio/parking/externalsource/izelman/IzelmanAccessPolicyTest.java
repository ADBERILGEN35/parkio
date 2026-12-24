package com.parkio.parking.externalsource.izelman;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.externalsource.MunicipalAccessClassification;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullAndEmptySource;
import org.junit.jupiter.params.provider.ValueSource;

class IzelmanAccessPolicyTest {
    /** The first is Göztepe Katlı as it is stored, the only such note in the lists of 2022. */
    @ParameterizedTest
    @ValueSource(strings = {
        "SUSUZDEDE PARKI ALTI — ABONE OTOPARKI",
        "ABONE OTOPARKI",
        "ABONE  OTOPARKI — 123 SK.",
        "123 SK. — Abone otoparkıdır",
        "123 SK. — ABONELİ OTOPARK",
        "123 SK. — aboneler otoparkı",
        "123 SK. — ABONELERE ÖZEL",
        "123 SK. — Abonelere özeldir",
        "123 SK. — ABONELERE ÖZEL OTOPARK",
        "123 SK. — SADECE ABONELER",
        "123 SK. — Sadece aboneler kullanabilir",
        "123 SK. — YALNIZ ABONE KABUL EDİLİR",
        "123 SK. — YALNIZCA ABONELER İÇİNDİR",
        "123 SK. — Yalnızca aboneler içindir",
        "123 SK. — PAZAR GÜNLERİ KAPALI, ABONE OTOPARKI",
        "123 SK. (Abone otoparkı)",
        "123 SK. - Abone otoparkı",
    })
    void aNoteThatKeepsOtherDriversOutIsRead(String address) {
        assertThat(IzelmanAccessPolicy.of(IzelmanSourceKeys.CLOSED, address))
                .isEqualTo(MunicipalAccessClassification.RESTRICTED);
        assertThat(IzelmanAccessPolicy.of(IzelmanSourceKeys.OPEN, address))
                .isEqualTo(MunicipalAccessClassification.RESTRICTED);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = {
        "SUSUZDEDE PARKI ALTI",
        "123 SK. — PAZAR GÜNLERİ KAPALI",
        "123 SK. — ABONE KABUL EDİLİR",
        "123 SK. — ABONELİK YAPILIR",
        "123 SK. — SADECE ABONELİK KARTLA",
        "123 SK. — Abonelere indirimli",
        "123 SK. — Abonelere özel fiyat",
        "123 SK. — Abone olmayanlar da girebilir",
        "ABONE OTOPARKI YANI",
        "ABONE OTOPARKI KARŞISI — PAZAR GÜNLERİ KAPALI",
    })
    void everyOtherAddressIsOpenToEverybody(String address) {
        assertThat(IzelmanAccessPolicy.of(IzelmanSourceKeys.CLOSED, address))
                .isEqualTo(MunicipalAccessClassification.PUBLIC);
    }

    @ParameterizedTest
    @NullAndEmptySource
    @ValueSource(strings = "SUSUZDEDE PARKI YANI")
    void behindABarrierThereAreSubscribersOnly(String address) {
        assertThat(IzelmanAccessPolicy.of(IzelmanSourceKeys.BARRIER, address))
                .isEqualTo(MunicipalAccessClassification.RESTRICTED);
    }
}
