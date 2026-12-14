// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use std::sync::Arc;

use anyhow::Context as _;
use sqlx::postgres::PgPoolOptions;
use tower_http::trace::TraceLayer;

mod auth;
mod config;
mod domain;
mod error;
mod mailer;
mod repo;
mod routes;
mod state;
mod storage;
mod urai;
mod worker;

use auth::clerk::ClerkVerifier;
use config::Config;
use state::AppState;

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "ob_service=debug,tower_http=debug,info".into()),
        )
        .init();

    let config = Config::from_env()?;

    let db = PgPoolOptions::new()
        .max_connections(10)
        .connect(&config.database_url)
        .await
        .context("connecting to Postgres")?;

    sqlx::migrate!()
        .run(&db)
        .await
        .context("running migrations")?;

    let mailer = mailer::Mailer::from_config(&config.smtp_url, &config.mail_from)
        .context("configuring the mailer")?;

    let storage = storage::Storage::from_config(&config)?;
    // Fail at boot rather than on somebody's first upload.
    storage
        .check()
        .await
        .context("reaching the attachment bucket")?;

    let state = AppState {
        clerk: Arc::new(ClerkVerifier::new(&config)),
        // No boot check against a live Urai the way the bucket gets one: the
        // feature degrades to "nothing is searchable", which is not worth
        // refusing to serve forms over.
        urai: urai::Knowledge::from_config(&config).map(Arc::new),
        mailer: Arc::new(mailer),
        storage: Arc::new(storage),
        db,
        config: Arc::new(config),
    };

    worker::spawn(state.clone());

    let bind_addr = state.config.bind_addr;
    let app = routes::router(state.config.max_upload_bytes)
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    let listener = tokio::net::TcpListener::bind(bind_addr)
        .await
        .with_context(|| format!("binding {bind_addr}"))?;

    tracing::info!(%bind_addr, "ob-service listening");

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .context("server error")?;

    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("failed to install Ctrl+C handler");
    };

    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("failed to install SIGTERM handler")
            .recv()
            .await;
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }

    tracing::info!("shutdown signal received");
}
