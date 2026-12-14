// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use std::sync::Arc;

use sqlx::PgPool;

use crate::auth::clerk::ClerkVerifier;
use crate::config::Config;
use crate::mailer::Mailer;
use crate::storage::Storage;
use crate::urai::Knowledge;

#[derive(Clone)]
pub struct AppState {
    pub db: PgPool,
    pub clerk: Arc<ClerkVerifier>,
    pub mailer: Arc<Mailer>,
    pub storage: Arc<Storage>,
    /// `None` when no `URAI_API_KEY` is set, which turns response knowledge off
    /// -- nothing is indexed and the response page hides its chat. A checkout
    /// without a Urai account must still be able to serve forms.
    pub urai: Option<Arc<Knowledge>>,
    pub config: Arc<Config>,
}
