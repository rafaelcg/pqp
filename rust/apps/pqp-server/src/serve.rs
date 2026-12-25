//! The listener. `axum::serve`, with one setting it does not offer: hyper
//! refuses a request with more than a hundred headers, and Node takes a thousand.

use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::extract::{ConnectInfo, State};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper_util::rt::TokioIo;
use hyper_util::server::graceful::GracefulShutdown;
use tokio::net::TcpListener;

use crate::app::{self, App};

/// `server.maxHeadersCount` in the Node this repository deploys (24). One more
/// is a 431 from both. Older ones let the rest through in silence.
const MAX_HEADERS: usize = 1_000;

/// Serves until `stop`, then finishes what has been started.
pub async fn serve(listener: TcpListener, app: Arc<App>, stop: impl Future<Output = ()>) {
    let mut http = http1::Builder::new();
    http.max_headers(MAX_HEADERS);
    let open = GracefulShutdown::new();
    let mut stop = std::pin::pin!(stop);
    loop {
        let accepted = tokio::select! {
            accepted = listener.accept() => accepted,
            () = &mut stop => break,
        };
        let (stream, from) = match accepted {
            Ok(accepted) => accepted,
            Err(error) => {
                // Out of file descriptors, most likely. Asking again at once
                // would be a loop that never waits.
                pqp_platform::event!("server.acceptFailed", reason = error);
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
        };
        let app = app.clone();
        let service = service_fn(move |request: hyper::Request<hyper::body::Incoming>| {
            let app = app.clone();
            async move { Ok::<_, Infallible>(answer(app, from, request.map(Body::new)).await) }
        });
        let connection = open.watch(http.serve_connection(TokioIo::new(stream), service));
        // An error here is a caller that went away.
        tokio::spawn(async move { drop(connection.await) });
    }
    drop(listener);
    open.shutdown().await;
}

async fn answer(
    app: Arc<App>,
    from: SocketAddr,
    request: hyper::Request<Body>,
) -> hyper::Response<Body> {
    app::handle(State(app), ConnectInfo(from), request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use pqp_platform::config::Config;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    async fn listening(stop: impl Future<Output = ()> + Send + 'static) -> SocketAddr {
        let config = Config::from_lookup(|name| match name {
            "DATABASE_URL" => Some("postgres://nobody@127.0.0.1:1/none".into()),
            "DEV_AUTH_BYPASS" => Some("true".into()),
            _ => None,
        });
        let app = Arc::new(App::new(config.unwrap()).unwrap());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(serve(listener, app, stop));
        address
    }

    async fn ask(address: SocketAddr, headers: &str) -> String {
        let mut stream = TcpStream::connect(address).await.unwrap();
        let text = format!("GET /health HTTP/1.1\r\nHost: a\r\nConnection: close\r\n{headers}\r\n");
        stream.write_all(text.as_bytes()).await.unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).await.unwrap();
        answer
    }

    #[tokio::test]
    async fn as_many_headers_as_node_takes() {
        let address = listening(std::future::pending()).await;
        // Beside Host and Connection.
        for (count, status) in [(0, "200"), (101, "200"), (998, "200"), (999, "431")] {
            let answer = ask(address, &"a:\r\n".repeat(count)).await;
            assert_eq!(&answer[9..12], status, "{count}");
        }
    }

    #[tokio::test]
    async fn stopping_closes_an_idle_connection_and_the_listener() {
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        let address = listening(async { drop(stopped.await) }).await;
        let mut idle = TcpStream::connect(address).await.unwrap();
        idle.write_all(b"GET /health HTTP/1.1\r\nHost: a\r\n\r\n")
            .await
            .unwrap();
        assert!(idle.read(&mut [0; 1024]).await.unwrap() > 0);
        stop.send(()).unwrap();
        let mut rest = Vec::new();
        let closed = idle.read_to_end(&mut rest);
        tokio::time::timeout(Duration::from_secs(2), closed)
            .await
            .expect("still open")
            .unwrap();
        assert!(TcpStream::connect(address).await.is_err());
    }
}
