package com.parkio.media.application;

import io.minio.BucketExistsArgs;
import io.minio.ListObjectsArgs;
import io.minio.MinioClient;
import io.minio.Result;
import io.minio.messages.Item;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * What a bucket gained since a test began, read directly from MinIO. A photo's key does not name its
 * owner, so this is how a test that uploads finds the stored objects; the tests of a class share
 * their bucket and run one after the other.
 */
final class BucketWatch {

    private final MinioClient minio;
    private final String bucket;
    private final Set<String> atStart;

    private BucketWatch(MinioClient minio, String bucket) throws Exception {
        this.minio = minio;
        this.bucket = bucket;
        this.atStart = Set.copyOf(versions());
    }

    /** Starts from what the bucket holds now; a bucket that is created later starts empty. */
    static BucketWatch start(MinioClient minio, String bucket) throws Exception {
        return new BucketWatch(minio, bucket);
    }

    /** Every version and delete marker that was added since and is still there. */
    List<String> added() throws Exception {
        return versions().stream().filter(version -> !atStart.contains(version)).toList();
    }

    private List<String> versions() throws Exception {
        List<String> versions = new ArrayList<>();
        if (!minio.bucketExists(BucketExistsArgs.builder().bucket(bucket).build())) {
            return versions;
        }
        for (Result<Item> result : minio.listObjects(ListObjectsArgs.builder().bucket(bucket).includeVersions(true)
                .recursive(true).build())) {
            Item item = result.get();
            versions.add(item.objectName() + "@" + item.versionId() + (item.isDeleteMarker() ? " (delete marker)" : ""));
        }
        return versions;
    }
}
