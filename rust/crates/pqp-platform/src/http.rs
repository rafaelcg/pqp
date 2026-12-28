//! `server/src/lib/http.ts`: the headers every answer carries.

use http::header::{self, HeaderMap, HeaderName, HeaderValue};

use crate::config::Cors;

pub const SECURITY_HEADERS: [(HeaderName, &str); 4] = [
    (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    (header::REFERRER_POLICY, "no-referrer"),
    (header::X_FRAME_OPTIONS, "DENY"),
    (
        HeaderName::from_static("cross-origin-resource-policy"),
        "cross-origin",
    ),
];

pub fn security_headers(headers: &mut HeaderMap) {
    for (name, value) in SECURITY_HEADERS {
        headers.insert(name, HeaderValue::from_static(value));
    }
}

impl Cors {
    /// Adds the CORS block. A listed origin is echoed; an unlisted one gets no
    /// `Allow-Origin` at all, which is what makes a browser refuse the answer.
    pub fn headers(&self, origin: Option<&HeaderValue>, headers: &mut HeaderMap) {
        for (name, value) in [
            (
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                "Content-Type, Authorization, If-None-Match, Idempotency-Key",
            ),
            (header::ACCESS_CONTROL_EXPOSE_HEADERS, "ETag, Retry-After"),
            (
                header::ACCESS_CONTROL_ALLOW_METHODS,
                "GET, POST, PUT, PATCH, DELETE, OPTIONS",
            ),
            (header::ACCESS_CONTROL_MAX_AGE, "7200"),
        ] {
            headers.insert(name, HeaderValue::from_static(value));
        }
        let any = HeaderValue::from_static("*");
        let answer = match (&self.allowed, origin) {
            (None, _) | (Some(_), None) => Some(any),
            (Some(allowed), Some(origin)) => origin
                .to_str()
                .ok()
                .map(|text| text.strip_suffix('/').unwrap_or(text))
                .filter(|text| allowed.iter().any(|one| one == text))
                .map(|_| origin.clone()),
        };
        if self.allowed.is_some() {
            headers.insert(header::VARY, HeaderValue::from_static("Origin"));
        }
        if let Some(answer) = answer {
            headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, answer);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn allow(allowed: Option<&[&str]>, origin: Option<&'static str>) -> Option<String> {
        let cors = Cors {
            allowed: allowed.map(|l| l.iter().map(|s| s.to_string()).collect()),
        };
        let mut headers = HeaderMap::new();
        cors.headers(origin.map(HeaderValue::from_static).as_ref(), &mut headers);
        headers
            .get("access-control-allow-origin")
            .map(|v| v.to_str().unwrap().to_owned())
    }

    #[test]
    fn a_stranger_gets_no_allow_origin() {
        let list = Some(&["https://pqp.gg"][..]);
        assert_eq!(allow(list, Some("https://evil.example")), None);
        assert_eq!(
            allow(list, Some("https://pqp.gg")).as_deref(),
            Some("https://pqp.gg")
        );
        assert_eq!(allow(list, None).as_deref(), Some("*"));
        assert_eq!(
            allow(None, Some("https://evil.example")).as_deref(),
            Some("*")
        );
    }
}
