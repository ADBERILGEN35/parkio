package com.parkio.parking.infrastructure.persistence.jpa;

import com.parkio.parking.infrastructure.persistence.entity.CalibrationObservationEntity;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface CalibrationObservationJpaRepository extends JpaRepository<CalibrationObservationEntity, UUID> {

    Optional<CalibrationObservationEntity> findByObservationId(UUID observationId);
}