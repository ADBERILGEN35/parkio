package com.parkio.parking.application.geocoding;

import static com.parkio.parking.application.exposure.GeographyDistanceMeters.haversineMeters;

import com.parkio.parking.application.MunicipalTwins;
import com.parkio.parking.application.port.MunicipalFacilityRepository;
import com.parkio.parking.application.port.MunicipalFacilityRepository.NamedCarPark;
import com.parkio.parking.externalsource.MunicipalDisplayNamePolicy;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.MunicipalSourcePublicationPolicy;
import com.parkio.parking.infrastructure.config.IzelmanProperties;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import com.parkio.parking.infrastructure.config.PublicExploreProperties;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.locks.Lock;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * Finds the published car parks of the cities by name. Those of OpenStreetMap are left to the place provider, whose
 * own data that is. The names are read once a minute and searched in memory, so a search asks the database nothing.
 */
@Component
public class CarParkNames {
    private static final Logger log = LoggerFactory.getLogger(CarParkNames.class);

    /** {@code whole}: the text is the name of a car park around here and says so: no other place can be meant. */
    public record Found(List<GeocodeResult> carParks, boolean whole) {
        static final Found NOTHING = new Found(List.of(), false);

        /** The provider has some of these car parks too, under the same name or under none. */
        boolean contains(GeocodeResult place) {
            List<String> words = words(place.primary());
            List<String> name = words.stream().filter(CarParkNames::isOwn).toList();
            return words.stream().anyMatch(CarParkNames::saysCarPark) && carParks.stream().anyMatch(carPark ->
                    haversineMeters(carPark.lat(), carPark.lng(), place.lat(), place.lng()) <= SAME_PLACE_METERS
                            && words(carPark.primary()).containsAll(name));
        }
    }

    private static final int MAX_FOUND = 3;
    private static final int MAX_CAR_PARKS = 5_000;
    private static final Duration KEPT = Duration.ofMinutes(1);
    private static final int AROUND_METERS = 50_000;
    private static final int SAME_PLACE_METERS = 150;

    private static final Set<String> CAR_PARK_WORDS = Set.of("ispark", "izelman", "izum");
    /** They tell car parks apart, but none is called just that. */
    private static final Set<String> SHARED_WORDS = Set.of("acik", "kapali", "katli", "zemin", "yer", "alti", "ustu",
            "yol", "kenari", "yani", "onu", "cep", "caddesi", "sokak", "bulvari", "mahallesi", "meydan", "meydani",
            "merkezi", "parki", "cami", "camii");

    private static final Comparator<Hit> BEST_FIRST = Comparator.comparing(Hit::farAway).thenComparing(Hit::rank)
            .thenComparing(Hit::meters).thenComparing(hit -> hit.carPark().name()).thenComparing(hit -> hit.carPark().id());

    private final MunicipalFacilityRepository facilities;
    private final MunicipalTwins twins;
    private final Clock clock;
    private final Map<GeocodeCaller, Published> published;

    public CarParkNames(MunicipalFacilityRepository facilities, MunicipalTwins twins,
                        MunicipalSourceProperties municipal, IzelmanProperties izelman,
                        PublicExploreProperties explore, Clock clock) {
        this.facilities = facilities;
        this.twins = twins;
        this.clock = clock;
        MunicipalSourcePublicationPolicy publication = new MunicipalSourcePublicationPolicy(municipal, izelman);
        this.published = Map.of(
                GeocodeCaller.SIGNED_IN, new Published(publication::publishableSourceKeys),
                GeocodeCaller.ANONYMOUS,
                new Published(() -> explore.isEnabled() ? explore.resolvedSourceKeys() : Set.of()));
    }

    /**
     * At most three car parks in whose name every word of the text stands, whole or as a beginning, with one slip
     * forgiven in a word of five letters or more; the best first. {@code near} stays in this process; without it nobody
     * knows which city is meant, and no name is {@code whole}.
     */
    public Found find(String text, GeocodeNear near, GeocodeCaller caller) {
        List<String> typed = words(text);
        if (KnownPlaces.isOnly(typed)) {
            return Found.NOTHING;
        }
        List<Hit> hits = published.get(caller).carParks().stream()
                .map(carPark -> hit(carPark, typed, near)).filter(Objects::nonNull).toList();
        // Where a name is written like that, nothing else was meant.
        boolean slip = hits.stream().allMatch(hit -> hit.rank() == Rank.WITH_A_SLIP);
        List<Hit> best = hits.stream().filter(hit -> slip || hit.rank() != Rank.WITH_A_SLIP)
                .sorted(BEST_FIRST).limit(MAX_FOUND).toList();
        return best.isEmpty() ? Found.NOTHING : new Found(
                best.stream().map(hit -> result(hit.carPark())).toList(),
                near != null && best.getFirst().whole() && !best.getFirst().farAway()
                        && typed.stream().anyMatch(CarParkNames::saysCarPark));
    }

    private enum Rank { THE_NAME, ALL_ITS_WORDS, A_PART, WITH_A_SLIP }

    private record Hit(NamedCarPark carPark, Rank rank, int meters) {
        boolean whole() {
            return rank == Rank.THE_NAME || rank == Rank.ALL_ITS_WORDS;
        }

        boolean farAway() {
            return meters > AROUND_METERS;
        }
    }

    private static Hit hit(Searchable carPark, List<String> typed, GeocodeNear near) {
        boolean own = false;
        boolean slip = false;
        for (int i = 0; i < typed.size(); i++) {
            String word = typed.get(i);
            boolean last = i == typed.size() - 1;
            if (isCarParkWord(word) || last && "otoparki".startsWith(word)) {
                continue;
            }
            int shortest = last && own ? 1 : KnownPlaces.SHORTEST_BEGINNING;
            List<String> meant = meant(word, carPark.name(), shortest);
            if (meant.isEmpty() && meant(word, carPark.area(), shortest).isEmpty()) {
                return null;
            }
            own |= meant.stream().anyMatch(CarParkNames::isOwn);
            slip |= !meant.isEmpty() && !meant.getFirst().startsWith(word);
        }
        if (!own) {
            return null;
        }
        NamedCarPark row = carPark.row();
        Rank rank = slip ? Rank.WITH_A_SLIP : typed.equals(words(row.name())) ? Rank.THE_NAME
                : typed.containsAll(carPark.name()) ? Rank.ALL_ITS_WORDS : Rank.A_PART;
        Hit hit = new Hit(row, rank,
                near == null ? 0 : haversineMeters(near.lat(), near.lng(), row.latitude(), row.longitude()));
        // Part of a name means a car park around the map; the whole name means that one, wherever it is.
        return hit.farAway() && !hit.whole() ? null : hit;
    }

    /** What a typed word can stand for in a name: the word itself, else those it begins, else those one slip away. */
    private static List<String> meant(String word, List<String> name, int shortestBeginning) {
        if (name.contains(word)) {
            return List.of(word);
        }
        if (word.length() < shortestBeginning || KnownPlaces.isNumber(word)) {
            return List.of();
        }
        List<String> begun = name.stream().filter(part -> part.startsWith(word)).toList();
        return !begun.isEmpty() || word.length() < KnownPlaces.SHORTEST_WITH_A_SLIP ? begun
                : name.stream().filter(part -> FoldedText.oneSlipApart(word, part)).toList();
    }

    private static boolean isOwn(String word) {
        return !isCarParkWord(word) && !SHARED_WORDS.contains(word) && !KnownPlaces.isNumber(word);
    }

    private static boolean isCarParkWord(String word) {
        return word.startsWith("otopark") || CAR_PARK_WORDS.contains(word);
    }

    /** "Kapalı Çarşı" and "Yeraltı Camii" are no car parks, but only a car park is "katlı". */
    private static boolean saysCarPark(String word) {
        return isCarParkWord(word) || word.equals("katli");
    }

    /** The lists write "Yer Altı" and "Yeraltı", "Pazar Yeri" and "Pazaryeri". */
    private static List<String> words(String text) {
        return List.of(FoldedText.of(text).replace("yeralti", "yer alti").replace("zeminalti", "zemin alti")
                .replace("pazaryeri", "pazar yeri").split(" "));
    }

    private static GeocodeResult result(NamedCarPark carPark) {
        String area = areaOf(carPark);
        return new GeocodeResult("car-park:" + carPark.id(), carPark.name() + ", " + area, carPark.name(), area,
                carPark.latitude(), carPark.longitude(), MunicipalSourceIdentity.provinceOf(carPark.sourceKey()),
                carPark.id());
    }

    private static String areaOf(NamedCarPark carPark) {
        String province = MunicipalSourceIdentity.provinceOf(carPark.sourceKey());
        String district = MunicipalDisplayNamePolicy.district(carPark.sourceKey(), carPark.addressText());
        return district == null ? province : district + ", " + province;
    }

    private record Searchable(NamedCarPark row, List<String> name, List<String> area) {}

    /** The car parks that one kind of caller may see. */
    private final class Published {
        private final Supplier<Set<String>> sourceKeys;
        private final Lock reading = new ReentrantLock();
        private volatile List<Searchable> carParks = List.of();
        private volatile Instant readAgainAt = Instant.MIN;

        private Published(Supplier<Set<String>> sourceKeys) {
            this.sourceKeys = sourceKeys;
        }

        /** One search a minute reads them; the others go on with what is known, and so does everybody without a database. */
        private List<Searchable> carParks() {
            if (!clock.instant().isBefore(readAgainAt) && reading.tryLock()) {
                try {
                    carParks = read();
                } catch (RuntimeException ex) {
                    log.warn("event=car_park_names_unreadable known={}", carParks.size(), ex);
                } finally {
                    readAgainAt = clock.instant().plus(KEPT);
                    reading.unlock();
                }
            }
            return carParks;
        }

        private List<Searchable> read() {
            Set<String> allowed = sourceKeys.get();
            Set<String> cities = allowed.stream().filter(key -> MunicipalSourceIdentity.provinceOf(key) != null)
                    .collect(Collectors.toSet());
            if (cities.isEmpty()) {
                return List.of();
            }
            List<NamedCarPark> rows = facilities.named(cities, MAX_CAR_PARKS);
            if (rows.size() == MAX_CAR_PARKS) {
                log.warn("event=car_park_names_cut_off limit={}", MAX_CAR_PARKS);
            }
            Set<UUID> servedByAnother = twins.reviewedCarParks(allowed);
            return rows.stream().filter(row -> !servedByAnother.contains(row.id()))
                    .map(row -> new Searchable(row,
                            words(row.name()).stream().filter(word -> !isCarParkWord(word)).toList(),
                            words(areaOf(row))))
                    .toList();
        }
    }
}
