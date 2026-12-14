// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Object storage for attachments.
//!
//! Garage locally, over its S3 API; GCS in production, over its own API with the
//! VM's instance service account. The `object_store` crate is one trait over
//! both, so the choice is made once in [`Storage::from_config`] -- no call site
//! knows which backend it is talking to.
//!
//! Bytes always pass through this service rather than going browser-to-store
//! directly. That keeps one place enforcing who may write, how large a file may
//! be and what type it may have, means the store never has to be reachable from
//! a browser, and removes the whole class of "presigned upload that was never
//! confirmed" orphans -- the row and the object are written in the same request.

use anyhow::Context as _;
use object_store::aws::AmazonS3Builder;
use object_store::gcp::GoogleCloudStorageBuilder;
use object_store::path::Path as StorePath;
use object_store::{Attribute, Attributes, ObjectStore, ObjectStoreExt, PutOptions, PutPayload};

use crate::config::{Config, StorageConfig};

pub struct Storage {
    store: Box<dyn ObjectStore>,
    /// `s3://bucket` or `gs://bucket`. Only for error messages; the store
    /// already knows its own bucket.
    location: String,
}

impl Storage {
    pub fn from_config(config: &Config) -> anyhow::Result<Self> {
        let store: Box<dyn ObjectStore> = match &config.storage {
            StorageConfig::S3 {
                endpoint,
                region,
                bucket,
                access_key_id,
                secret_access_key,
                path_style,
            } => {
                let mut builder = AmazonS3Builder::new()
                    .with_bucket_name(bucket)
                    .with_region(region)
                    .with_access_key_id(access_key_id)
                    .with_secret_access_key(secret_access_key)
                    // Path-style (`http://host/bucket/key`), which is the default
                    // here. Virtual-host style needs wildcard DNS, and localhost
                    // has none.
                    .with_virtual_hosted_style_request(!path_style);

                if !endpoint.is_empty() {
                    // Plain HTTP has to be opted into, and only ever points at a
                    // local Garage: a real endpoint is https and this stays false.
                    let insecure = endpoint.starts_with("http://");
                    builder = builder.with_endpoint(endpoint).with_allow_http(insecure);
                }

                Box::new(builder.build().context("configuring S3 storage")?)
            }
            // `from_env` only contributes credentials (`GOOGLE_*` variables), for
            // running against a real bucket off GCE. With none set, object_store
            // falls through to gcloud's application-default credentials and then
            // the metadata server -- the instance service account in production.
            // The bucket always comes from our own config.
            StorageConfig::Gcs { bucket } => Box::new(
                GoogleCloudStorageBuilder::from_env()
                    .with_bucket_name(bucket)
                    .build()
                    .context("configuring GCS storage")?,
            ),
        };

        Ok(Self {
            store,
            location: config.storage.location(),
        })
    }

    /// Writes an object. The key is always server-generated -- see
    /// `repo::attachments::storage_key`.
    pub async fn put(&self, key: &str, content_type: &str, bytes: Vec<u8>) -> anyhow::Result<()> {
        let options = PutOptions {
            // So a download served straight from the store, or from a bucket
            // browser, still has the right type.
            attributes: Attributes::from_iter([(Attribute::ContentType, content_type.to_string())]),
            ..Default::default()
        };

        self.store
            .put_opts(&StorePath::from(key), PutPayload::from(bytes), options)
            .await
            .with_context(|| format!("storing object {key}"))?;

        Ok(())
    }

    /// Opens an object for streaming back to a caller.
    pub async fn get(&self, key: &str) -> anyhow::Result<object_store::GetResult> {
        self.store
            .get(&StorePath::from(key))
            .await
            .with_context(|| format!("reading object {key}"))
    }

    /// Deletes an object.
    ///
    /// A missing object is not an error: the row is deleted first, so a retry
    /// after a half-finished delete must succeed rather than wedge.
    pub async fn delete(&self, key: &str) -> anyhow::Result<()> {
        match self.store.delete(&StorePath::from(key)).await {
            Ok(()) | Err(object_store::Error::NotFound { .. }) => Ok(()),
            Err(e) => Err(e).with_context(|| format!("deleting object {key}")),
        }
    }

    /// Fails fast at boot if the bucket is missing or the credentials are wrong.
    ///
    /// Without this the first symptom is a participant's upload failing, long
    /// after whoever mis-set the environment has moved on. A `NotFound` for the
    /// probe key is the *success* case -- it means the request was signed,
    /// accepted and answered by a real bucket.
    pub async fn check(&self) -> anyhow::Result<()> {
        match self.store.head(&StorePath::from("_boot_check")).await {
            Ok(_) | Err(object_store::Error::NotFound { .. }) => Ok(()),
            Err(e) => Err(e).with_context(|| format!("checking bucket {}", self.location)),
        }
    }
}
