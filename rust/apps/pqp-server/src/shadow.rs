//! Shadow mode: Node answers, we work out our own answer afterwards, and only
//! count whether the two were the same.
//!
//! What differed is named by its place (`roles[].position`), never by its
//! value: these are people's servers, and logs travel.

use axum::body::Bytes;
use axum::http::header::{self, HeaderMap, HeaderName};
use axum::http::{Response, StatusCode};
use serde_json::Value;

/// About the moment or the connection, not the answer.
const IGNORED: [HeaderName; 4] = [
    header::DATE,
    header::CONNECTION,
    header::CONTENT_LENGTH,
    header::TRANSFER_ENCODING,
];

/// Whether Node's answer says anything about the route. A limiter's refusal
/// depends on who asked how often, and a failure is not an answer.
pub fn is_comparable(status: StatusCode) -> bool {
    status != StatusCode::TOO_MANY_REQUESTS && !status.is_server_error()
}

/// The first place where the two differ, or `None`.
pub fn difference(node: &Response<Bytes>, own: &Response<Bytes>) -> Option<String> {
    if node.status() != own.status() {
        return Some(format!(
            "status node={} own={}",
            node.status(),
            own.status()
        ));
    }
    if let Some(name) = header_difference(node.headers(), own.headers()) {
        return Some(format!("header {name}"));
    }
    if node.body() == own.body() {
        return None;
    }
    let parse = |body: &Bytes| serde_json::from_slice::<Value>(body);
    let place = match (parse(node.body()), parse(own.body())) {
        (Ok(node), Ok(own)) => value_difference(&node, &own, ""),
        _ => None,
    };
    // Equal values in other bytes: key order, escaping, spacing.
    Some(format!("body {}", place.unwrap_or("bytes".into())))
}

fn header_difference(node: &HeaderMap, own: &HeaderMap) -> Option<HeaderName> {
    node.keys()
        .chain(own.keys())
        .filter(|name| !IGNORED.contains(name))
        .find(|name| !node.get_all(*name).iter().eq(own.get_all(*name)))
        .cloned()
}

fn value_difference(node: &Value, own: &Value, place: &str) -> Option<String> {
    match (node, own) {
        (Value::Object(a), Value::Object(b)) => a.keys().chain(b.keys()).find_map(|key| {
            let place = format!("{place}.{}", name(key));
            match (a.get(key), b.get(key)) {
                (Some(a), Some(b)) => value_difference(a, b, &place),
                _ => Some(place),
            }
        }),
        (Value::Array(a), Value::Array(b)) if a.len() != b.len() => Some(format!("{place}.length")),
        (Value::Array(a), Value::Array(b)) => a
            .iter()
            .zip(b)
            .find_map(|(a, b)| value_difference(a, b, &format!("{place}[]"))),
        _ => (node != own).then(|| place.to_owned()),
    }
}

/// A key is part of the shape unless it is somebody's id.
fn name(key: &str) -> &str {
    let is_word = key.len() <= 40 && key.bytes().all(|b| b.is_ascii_alphabetic() || b == b'_');
    if is_word { key } else { "*" }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn answer(status: u16, cors: &'static str, body: &'static str) -> Response<Bytes> {
        Response::builder()
            .status(status)
            .header("access-control-allow-origin", cors)
            .header("date", body.len())
            .body(Bytes::from_static(body.as_bytes()))
            .unwrap()
    }

    #[test]
    fn it_names_the_place_and_never_the_value() {
        let node = answer(200, "*", r#"{"bans":[{"tag":"ana#1"},{"tag":"bia#2"}]}"#);
        let place = |own| difference(&node, &own);
        let tag = answer(200, "*", r#"{"bans":[{"tag":"ana#1"},{"tag":null}]}"#);
        assert_eq!(place(tag).unwrap(), "body .bans[].tag");
        let fewer = answer(200, "*", r#"{"bans":[]}"#);
        assert_eq!(place(fewer).unwrap(), "body .bans.length");
        let spaced = answer(200, "*", r#"{"bans": [{"tag":"ana#1"},{"tag":"bia#2"}]}"#);
        assert_eq!(place(spaced).unwrap(), "body bytes");
        assert_eq!(
            place(answer(200, "x", "{}")).unwrap(),
            "header access-control-allow-origin"
        );
        assert_eq!(
            place(answer(403, "*", "{}")).unwrap(),
            "status node=200 OK own=403 Forbidden"
        );
        assert_eq!(
            difference(
                &answer(200, "*", r#"{"0a1b-2":1}"#),
                &answer(200, "*", r#"{"0a1b-2":2}"#)
            )
            .unwrap(),
            "body .*"
        );
        assert_eq!(difference(&node, &node), None);
    }
}
