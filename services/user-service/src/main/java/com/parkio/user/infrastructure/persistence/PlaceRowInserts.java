package com.parkio.user.infrastructure.persistence;

import com.parkio.user.domain.place.FavouriteDestination;
import com.parkio.user.domain.place.FavouriteParking;
import com.parkio.user.domain.place.PlaceIdentity;
import com.parkio.user.domain.place.RecentDestination;
import com.parkio.user.domain.place.RecentParking;
import com.parkio.user.domain.place.SavedPlace;
import java.sql.Timestamp;
import java.time.Instant;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Inserts of places, favourites and recents that a concurrent identical request may have made first. A JPA
 * {@code save} defers the INSERT to the flush, so its unique violation surfaces where no catch block can handle it,
 * and once PostgreSQL has raised it the transaction is aborted and cannot even re-read the winner. Here the INSERT
 * runs at once with {@code ON CONFLICT DO NOTHING}: when another transaction holds the same key, the statement waits
 * for it, and after its commit inserts nothing and the caller re-reads the row it made. Each method answers whether
 * this call inserted the row. Runs on the transaction's own connection.
 */
@Component
public class PlaceRowInserts {

    private final JdbcTemplate jdbc;

    public PlaceRowInserts(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public boolean savedPlace(SavedPlace place) {
        return jdbc.update("""
                INSERT INTO saved_places (id, user_profile_id, kind, label, latitude, longitude, source,
                    place_provider, place_provider_place_id, subtitle, created_at, updated_at, version)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
                ON CONFLICT DO NOTHING
                """,
                place.id(), place.userProfileId(), place.kind().name(), place.label(), place.latitude(),
                place.longitude(), place.source().name(), provider(place.placeIdentity()),
                providerPlaceId(place.placeIdentity()), place.subtitle(), timestamp(place.createdAt()),
                timestamp(place.updatedAt())) == 1;
    }

    public boolean favouriteDestination(FavouriteDestination favourite) {
        return jdbc.update("""
                INSERT INTO favourite_destinations (id, user_profile_id, label, latitude, longitude, source,
                    place_provider, place_provider_place_id, subtitle, duplicate_key, created_at, updated_at, version)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
                ON CONFLICT DO NOTHING
                """,
                favourite.id(), favourite.userProfileId(), favourite.label(), favourite.latitude(),
                favourite.longitude(), favourite.source().name(), provider(favourite.placeIdentity()),
                providerPlaceId(favourite.placeIdentity()), favourite.subtitle(), favourite.duplicateKey(),
                timestamp(favourite.createdAt()), timestamp(favourite.updatedAt())) == 1;
    }

    public boolean favouriteParking(FavouriteParking favourite) {
        return jdbc.update("""
                INSERT INTO favourite_parking (id, user_profile_id, target_kind, target_id, created_at, version)
                VALUES (?, ?, ?, ?, ?, 0)
                ON CONFLICT DO NOTHING
                """,
                favourite.id(), favourite.userProfileId(), favourite.targetKind().name(), favourite.targetId(),
                timestamp(favourite.createdAt())) == 1;
    }

    public boolean recentDestination(RecentDestination recent) {
        return jdbc.update("""
                INSERT INTO recent_destinations (id, user_profile_id, label, latitude, longitude, source,
                    place_provider, place_provider_place_id, subtitle, duplicate_key, first_used_at, last_used_at,
                    use_count, version)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
                ON CONFLICT DO NOTHING
                """,
                recent.id(), recent.userProfileId(), recent.label(), recent.latitude(), recent.longitude(),
                recent.source().name(), provider(recent.placeIdentity()), providerPlaceId(recent.placeIdentity()),
                recent.subtitle(), recent.duplicateKey(), timestamp(recent.firstUsedAt()),
                timestamp(recent.lastUsedAt()), recent.useCount()) == 1;
    }

    public boolean recentParking(RecentParking recent) {
        return jdbc.update("""
                INSERT INTO recent_parking (id, user_profile_id, target_kind, target_id, first_used_at, last_used_at,
                    use_count, version)
                VALUES (?, ?, ?, ?, ?, ?, ?, 0)
                ON CONFLICT DO NOTHING
                """,
                recent.id(), recent.userProfileId(), recent.targetKind().name(), recent.targetId(),
                timestamp(recent.firstUsedAt()), timestamp(recent.lastUsedAt()), recent.useCount()) == 1;
    }

    private static String provider(PlaceIdentity identity) {
        return identity == null ? null : identity.provider();
    }

    private static String providerPlaceId(PlaceIdentity identity) {
        return identity == null ? null : identity.providerPlaceId();
    }

    private static Timestamp timestamp(Instant instant) {
        return Timestamp.from(instant);
    }
}
