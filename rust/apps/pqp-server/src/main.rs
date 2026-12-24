//! The Rust half of the pqp API.
//!
//! Serves the routes that have moved and hands everything else to Node
//! (`NODE_UPSTREAMS`). The plan, the order and what each step has to prove:
//! `docs/plans/RUST_BACKEND.md`.

mod app;
mod forward;
mod identity;
mod membership;
mod routes;
mod server_admin;
mod shadow;

use std::net::{Ipv6Addr, SocketAddr};
use std::process::ExitCode;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::Router;
use pqp_platform::bus::Frame;
use pqp_platform::config::Config;
use pqp_platform::event;
use pqp_platform::pool_health::SAMPLE_INTERVAL;
use tokio::net::TcpListener;

use crate::app::App;

/// The one topic anything here acts on. `FLAGS_BUS_TOPIC` in Node.
const FLAGS_CHANGED: &str = "flags.changed";

fn main() -> ExitCode {
    match std::env::args().nth(1).as_deref() {
        // The container's health check is this same binary, so the image needs
        // neither a shell nor curl.
        Some("healthcheck") => return healthcheck(),
        // What has moved, one per line. The contract harness refuses to pass
        // while a route printed here has no case.
        Some("routes") => {
            routes::ROUTES
                .iter()
                .for_each(|route| println!("{}", route.label));
            return ExitCode::SUCCESS;
        }
        _ => {}
    }
    let runtime = match tokio::runtime::Runtime::new() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("Failed to start server: {error}");
            return ExitCode::FAILURE;
        }
    };
    match runtime.block_on(serve()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Failed to start server: {error}");
            ExitCode::FAILURE
        }
    }
}

async fn serve() -> Result<(), String> {
    let config = Config::from_env()?;
    if config.production && config.cors.allowed.is_none() {
        event!(
            "cors.wildcard_in_production",
            warning = "CORS_ALLOWED_ORIGINS is unset"
        );
    }
    let app = Arc::new(App::new(config)?);
    wait_for_trusted_database(&app).await;
    let config = &app.config;
    let listener = bind(config.listen_host.as_deref(), config.port).await?;
    let metrics = match &config.metrics_listen {
        Some(address) => Some(
            TcpListener::bind(address)
                .await
                .map_err(|e| format!("METRICS_LISTEN {address}: {e}"))?,
        ),
        None => None,
    };

    for route in &routes::ROUTES {
        app.metrics.declare(route.label);
    }
    let verified = app.db.verify(&routes::statements()).await?;
    event!(
        "server.start",
        version = app.config.version,
        port = app.config.port,
        schemaVerified = verified,
    );

    tokio::spawn(app.db.clone().watch());
    if let Some(nodes) = &app.nodes {
        tokio::spawn(nodes.clone().watch());
    }
    // Before the first request, so that a restart does not begin by handing a
    // group back to Node. If Postgres is away, the environment answers.
    if let Err(error) = app.flags.load(&app.db).await {
        event!("flags.loadFailed", error = error);
    }
    tokio::spawn({
        let app = app.clone();
        async move { app.flags.watch(&app.db).await }
    });
    if app.config.bus_enabled {
        let app = app.clone();
        tokio::spawn(async move {
            let changed = |frame: Frame| {
                if frame.topic == FLAGS_CHANGED {
                    app.flags.refresh();
                }
            };
            let resumed = || app.flags.refresh();
            app.bus.listen(app.db.clone(), resumed, changed).await;
        });
    }
    tokio::spawn({
        let app = app.clone();
        async move {
            let mut ticks = tokio::time::interval(SAMPLE_INTERVAL);
            loop {
                ticks.tick().await;
                app.pool_health.sample(Instant::now(), app.db.stats());
                app.db.close_idle();
            }
        }
    });
    if let Some(metrics) = metrics {
        let router = Router::new().fallback(app::metrics).with_state(app.clone());
        tokio::spawn(async move { drop(axum::serve(metrics, router).await) });
    }

    let router = Router::new().fallback(app::handle).with_state(app.clone());
    let drain = app.drain.clone();
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        if let Err(error) = drain.until_settled().await {
            event!("server.drain.noSignals", reason = error);
            std::future::pending::<()>().await;
        }
    })
    .await
    .map_err(|error| error.to_string())?;
    app.db.close();
    event!("server.stopped");
    Ok(())
}

/// Holds the boot while the database's certificate is not acceptable:
/// `waitForTrustedDatabase` in `server/src/lib/db-tls.ts`, for its reasons.
async fn wait_for_trusted_database(app: &App) {
    while let Some(problem) = app.db.certificate_problem().await {
        event!("db.certificate.refused", problem = problem);
        eprintln!(
            "[db] NOT STARTING: the database's certificate is not acceptable: {problem}. \
             Fix DATABASE_CA_CERT, or empty it to go back to an unchecked connection, \
             and recreate this container."
        );
        tokio::time::sleep(Duration::from_secs(30)).await;
    }
}

/// Every interface by default, IPv4 included, as Node's `listen(port)` does;
/// a host with IPv6 switched off gets IPv4 alone.
async fn bind(host: Option<&str>, port: u16) -> Result<TcpListener, String> {
    let bound = match host {
        Some(host) => TcpListener::bind((host, port)).await,
        None => match TcpListener::bind((Ipv6Addr::UNSPECIFIED, port)).await {
            Ok(listener) => Ok(listener),
            Err(_) => TcpListener::bind(("0.0.0.0", port)).await,
        },
    };
    bound.map_err(|error| format!("port {port}: {error}"))
}

fn healthcheck() -> ExitCode {
    use std::io::{Read, Write};

    let port = std::env::var("PORT")
        .ok()
        .and_then(|p| p.parse().ok())
        .unwrap_or(3001);
    let host = std::env::var("LISTEN_HOST")
        .ok()
        .filter(|host| !host.is_empty());
    let ask = || -> std::io::Result<bool> {
        let mut stream =
            std::net::TcpStream::connect((host.as_deref().unwrap_or("127.0.0.1"), port))?;
        stream.set_read_timeout(Some(Duration::from_secs(3)))?;
        stream
            .write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")?;
        let mut status = [0; 12];
        stream.read_exact(&mut status)?;
        Ok(&status == b"HTTP/1.1 200")
    };
    if ask().unwrap_or(false) {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}
