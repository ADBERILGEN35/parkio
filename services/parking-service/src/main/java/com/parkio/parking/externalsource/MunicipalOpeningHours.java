package com.parkio.parking.externalsource;

/**
 * One pair of hours, "HH:mm" in local time: the city names no other for any day it mentions. That is not "every
 * day": İSPARK and İZELMAN name no day, and nobody mentions holidays. {@code closes} is before {@code opens} where
 * a car park closes after midnight, and midnight is {@code 24:00} or {@code 00:00}, as the city writes it.
 */
public record MunicipalOpeningHours(String opens, String closes) {}
