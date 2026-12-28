//! Against sockets, not mocks: what matters is the bytes Node would see.

use std::convert::Infallible;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use http_body_util::{BodyExt, StreamBody};
use hyper::body::{Bytes, Frame};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::mpsc;

use super::*;

const OK: &[u8] = b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok";

/// A Node that runs `serve` on each connection and counts them.
async fn node<F, Fut>(serve: F) -> (String, Arc<AtomicUsize>)
where
    F: Fn(TcpStream) -> Fut + Send + 'static,
    Fut: Future<Output = ()> + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    let seen = Arc::new(AtomicUsize::new(0));
    let count = seen.clone();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            count.fetch_add(1, Ordering::SeqCst);
            tokio::spawn(serve(stream));
        }
    });
    (address, seen)
}

async fn head(stream: &mut TcpStream) -> String {
    let mut text = Vec::new();
    while !text.ends_with(b"\r\n\r\n") {
        text.push(stream.read_u8().await.unwrap());
    }
    String::from_utf8(text).unwrap()
}

async fn answers(mut stream: TcpStream) {
    head(&mut stream).await;
    stream.write_all(OK).await.unwrap();
}

/// Takes the request and goes away: a Node killed in the middle.
async fn dies(mut stream: TcpStream) {
    head(&mut stream).await;
}

async fn nobody() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    listener.local_addr().unwrap().to_string()
}

fn request(method: Method, body: &'static str) -> Request<Body> {
    let mut request = Request::new(Body::from(body));
    *request.method_mut() = method;
    *request.uri_mut() = "/api/servers/x/roles?a=1&a=%20".parse().unwrap();
    request
}

async fn text(response: Response<Body>) -> String {
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    String::from_utf8(bytes.to_vec()).unwrap()
}

#[tokio::test]
async fn node_sees_what_the_proxy_sent() {
    let (tell, mut told) = mpsc::unbounded_channel();
    let (address, _) = node(move |mut stream| {
        let tell = tell.clone();
        async move {
            tell.send(head(&mut stream).await).unwrap();
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nSet-Cookie: a\r\nSet-Cookie: b\r\nKeep-Alive: timeout=5\r\n\
                      Connection: keep-alive\r\nContent-Length: 0\r\n\r\n",
                )
                .await
                .unwrap();
        }
    })
    .await;
    let mut request = request(Method::POST, "{}");
    for (name, value) in [
        ("host", "api.pqp.gg"),
        ("x-forwarded-for", "203.0.113.7"),
        ("x-forwarded-proto", "https"),
        ("authorization", "Bearer t"),
        ("cookie", "a=1"),
        ("cookie", "b=2"),
        ("content-length", "2"),
        ("connection", "x-private, keep-alive"),
        ("x-private", "1"),
        ("te", "trailers"),
    ] {
        request.headers_mut().append(
            HeaderName::from_static(name),
            HeaderValue::from_static(value),
        );
    }
    let response = Nodes::new(&[address]).send(request).await.unwrap();
    assert_eq!(response.headers().get_all("set-cookie").iter().count(), 2);
    assert!(!response.headers().contains_key("keep-alive"));

    let seen = told.recv().await.unwrap().to_lowercase();
    let mut lines: Vec<&str> = seen.trim_end().split("\r\n").collect();
    assert_eq!(
        lines.remove(0),
        "post /api/servers/x/roles?a=1&a=%20 http/1.1"
    );
    lines.sort_unstable();
    assert_eq!(
        lines,
        [
            "authorization: bearer t",
            "connection: close",
            "content-length: 2",
            "cookie: a=1",
            "cookie: b=2",
            "host: api.pqp.gg",
            "x-forwarded-for: 203.0.113.7",
            "x-forwarded-proto: https",
        ]
    );
}

#[tokio::test]
async fn bodies_stream_both_ways() {
    // This Node answers each chunk before the next one is sent, so anything
    // that collected a body first would wait for ever.
    let (address, _) = node(|mut stream| async move {
        head(&mut stream).await;
        let start = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n";
        stream.write_all(start).await.unwrap();
        for _ in 0..2 {
            let mut chunk = [0; 8];
            stream.read_exact(&mut chunk).await.unwrap();
            assert_eq!(&chunk[..3], b"3\r\n");
            stream.write_all(&chunk).await.unwrap();
        }
        stream.write_all(b"0\r\n\r\n").await.unwrap();
    })
    .await;
    let (send, mut receive) = mpsc::unbounded_channel::<Result<Frame<Bytes>, Infallible>>();
    let stream = futures_util::stream::poll_fn(move |cx| receive.poll_recv(cx));
    let mut upload = request(Method::POST, "");
    *upload.body_mut() = Body::new(StreamBody::new(stream));

    let exchange = async {
        let mut answer = Nodes::new(&[address])
            .send(upload)
            .await
            .unwrap()
            .into_body();
        for part in ["one", "two"] {
            send.send(Ok(Frame::data(Bytes::from_static(part.as_bytes()))))
                .unwrap();
            let frame = answer.frame().await.unwrap().unwrap();
            assert_eq!(frame.into_data().unwrap(), part);
        }
        drop(send);
    };
    timeout(Duration::from_secs(5), exchange)
        .await
        .expect("a body was held back");
}

#[tokio::test]
async fn a_write_is_sent_once_even_if_the_answer_never_comes() {
    let (first, one) = node(dies).await;
    let (second, two) = node(dies).await;
    let nodes = Nodes::new(&[first, second]);
    let failure = nodes.send(request(Method::POST, "{}")).await.unwrap_err();
    assert_eq!(failure, Failure::Lost("connection closed"));
    assert_eq!(failure.status(), StatusCode::BAD_GATEWAY);
    assert_eq!(one.load(Ordering::SeqCst) + two.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn a_write_nobody_has_seen_yet_goes_to_the_other_node() {
    let (up, _) = node(answers).await;
    let nodes = Nodes::new(&[nobody().await, up]);
    for _ in 0..4 {
        let answer = nodes.send(request(Method::POST, "{}")).await.unwrap();
        assert_eq!(text(answer).await, "ok");
    }
}

#[tokio::test]
async fn a_read_is_asked_again() {
    let (up, _) = node(answers).await;
    let (down, _) = node(dies).await;
    let nodes = Nodes::new(&[down, up]);
    for _ in 0..4 {
        let answer = nodes.send(request(Method::GET, "")).await.unwrap();
        assert_eq!(text(answer).await, "ok");
    }
}

#[tokio::test]
async fn a_node_that_accepts_and_says_nothing_stops_being_chosen() {
    let (stuck, asked) = node(|stream| async move {
        let _open = stream;
        std::future::pending::<()>().await;
    })
    .await;
    let (up, _) = node(answers).await;
    let nodes = Arc::new(Nodes::new(&[stuck, up]));
    let watch = tokio::spawn(nodes.clone().watch());
    timeout(Duration::from_secs(5), async {
        while nodes.health().all(|(_, healthy)| healthy) {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("never noticed");
    watch.abort();
    let before = asked.load(Ordering::SeqCst);
    for _ in 0..4 {
        nodes.send(request(Method::POST, "{}")).await.unwrap();
    }
    assert_eq!(asked.load(Ordering::SeqCst), before);
}

#[tokio::test]
async fn an_answer_that_comes_before_the_whole_upload_is_delivered() {
    let (address, _) = node(|mut stream| async move {
        head(&mut stream).await;
        let refusal = b"HTTP/1.1 413 Payload Too Large\r\nContent-Length: 3\r\n\r\nbig";
        stream.write_all(refusal).await.unwrap();
        // Keeps reading, as Node does, so that the refusal is not reset away.
        let _ = tokio::io::copy(&mut stream, &mut tokio::io::sink()).await;
    })
    .await;
    let mut upload = request(Method::POST, "");
    *upload.body_mut() = Body::from(vec![b'x'; 4 << 20]);
    let answer = Nodes::new(&[address]).send(upload).await.unwrap();
    assert_eq!(answer.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(text(answer).await, "big");
}

/// Reads one request after another off a connection, as Node does.
async fn keeps_answering(mut stream: TcpStream) {
    while let Ok(1) = stream.peek(&mut [0]).await {
        head(&mut stream).await;
        stream.write_all(OK).await.unwrap();
    }
}

async fn read(nodes: &Nodes) {
    let answer = nodes.send(request(Method::GET, "")).await.unwrap();
    assert_eq!(text(answer).await, "ok");
    // The connection comes back a moment after the answer has been read.
    sleep(Duration::from_millis(20)).await;
}

#[tokio::test]
async fn reads_share_a_connection_and_writes_do_not() {
    let (up, connections) = node(keeps_answering).await;
    let nodes = Nodes::new(&[up]);
    for _ in 0..5 {
        read(&nodes).await;
    }
    assert_eq!(connections.load(Ordering::SeqCst), 1);
    for _ in 0..2 {
        nodes.send(request(Method::POST, "{}")).await.unwrap();
    }
    assert_eq!(connections.load(Ordering::SeqCst), 3);
}

#[tokio::test]
async fn a_kept_connection_that_closes_under_a_read_costs_nothing() {
    // Answers once, and closes when the second request is already there.
    let (up, connections) = node(|mut stream| async move {
        head(&mut stream).await;
        stream.write_all(OK).await.unwrap();
        let _ = stream.peek(&mut [0]).await;
    })
    .await;
    let nodes = Nodes::new(&[up]);
    for _ in 0..4 {
        read(&nodes).await;
    }
    assert_eq!(connections.load(Ordering::SeqCst), 4);
    assert!(nodes.health().all(|(_, healthy)| healthy));
}

#[tokio::test]
async fn an_answer_nobody_finished_reading_does_not_lend_its_connection() {
    let (up, connections) = node(|mut stream| async move {
        head(&mut stream).await;
        let start = b"HTTP/1.1 200 OK\r\nContent-Length: 9999999\r\n\r\n";
        stream.write_all(start).await.unwrap();
        let _ = tokio::io::copy(&mut stream, &mut tokio::io::sink()).await;
    })
    .await;
    let nodes = Nodes::new(&[up]);
    for asked in 1..=3 {
        drop(nodes.send(request(Method::GET, "")).await.unwrap());
        sleep(Duration::from_millis(20)).await;
        assert_eq!(connections.load(Ordering::SeqCst), asked);
        assert!(nodes.nodes[0].kept().is_empty());
    }
}

#[tokio::test]
async fn a_connection_is_let_go_before_node_would() {
    let (up, _) = node(keeps_answering).await;
    let nodes = Nodes::new(&[up]);
    read(&nodes).await;
    assert!(nodes.nodes[0].take_kept().is_some());
    read(&nodes).await;
    nodes.nodes[0].kept()[0].since -= KEPT_FOR;
    assert!(nodes.nodes[0].take_kept().is_none());
}

#[tokio::test]
async fn nothing_is_kept_to_a_node_that_is_going_away() {
    let (up, _) = node(keeps_answering).await;
    let nodes = Nodes::new(&[up]);
    read(&nodes).await;
    nodes.nodes[0].set_healthy(false);
    assert!(nodes.nodes[0].kept().is_empty());
    // An answer that was still on its way does not bring one back.
    read(&nodes).await;
    assert!(nodes.nodes[0].kept().is_empty());
}

#[tokio::test]
async fn a_read_that_kills_whoever_gets_it_is_not_handed_round() {
    let (first, one) = node(dies).await;
    let (second, two) = node(dies).await;
    let nodes = Nodes::new(&[first, second]);
    let started = Instant::now();
    let failure = nodes.send(request(Method::GET, "")).await.unwrap_err();
    assert_eq!(failure, Failure::Lost("connection closed"));
    let asked = (one.load(Ordering::SeqCst), two.load(Ordering::SeqCst));
    assert_eq!(asked, (1, 1));
    assert!(started.elapsed() < Duration::from_secs(1));
}

#[tokio::test]
async fn a_read_still_waits_for_a_node_that_is_being_replaced() {
    let (dying, asked) = node(dies).await;
    let coming = nobody().await;
    let nodes = Nodes::new(&[dying, coming.clone()]);
    tokio::spawn(async move {
        sleep(Duration::from_millis(600)).await;
        let listener = TcpListener::bind(coming).await.unwrap();
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(answers(stream));
        }
    });
    let answer = nodes.send(request(Method::GET, "")).await.unwrap();
    assert_eq!(text(answer).await, "ok");
    assert_eq!(asked.load(Ordering::SeqCst), 1);
}
