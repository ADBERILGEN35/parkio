package com.parkio.gateway.infrastructure.config;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.util.unit.DataSize;

/**
 * Binds {@code parkio.gateway.request-body.*}: the largest request body the gateway accepts,
 * per kind of route. Every route but the photo upload carries small JSON, so one upload-sized
 * limit for all of them would let a few oversized requests exhaust a service's memory.
 */
@ConfigurationProperties(prefix = "parkio.gateway.request-body")
public class RequestBodyLimitProperties {

    private DataSize maxSize = DataSize.ofKilobytes(64);
    private DataSize uploadMaxSize = DataSize.ofMegabytes(15);

    public DataSize getMaxSize() {
        return maxSize;
    }

    public void setMaxSize(DataSize maxSize) {
        this.maxSize = maxSize;
    }

    public DataSize getUploadMaxSize() {
        return uploadMaxSize;
    }

    public void setUploadMaxSize(DataSize uploadMaxSize) {
        this.uploadMaxSize = uploadMaxSize;
    }
}
