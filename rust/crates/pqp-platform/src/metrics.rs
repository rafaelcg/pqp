//! Counters in the Prometheus text format, served on a listener of their own.
//!
//! The number that matters while pieces move is `pqp_http_requests_total` by
//! route: a route that was switched to Rust and reads zero is a switch that
//! did not switch (CLAUDE.md pitfalls 9 and 12).

use std::collections::BTreeMap;
use std::fmt::Write;
use std::sync::Mutex;
use std::time::Duration;

use crate::breaker::{Breaker, State};
use crate::db::PoolStats;

const BUCKETS_MS: [u64; 9] = [1, 2, 5, 10, 25, 100, 500, 2_500, 10_000];

#[derive(Default)]
struct Latency {
    counts: [u64; BUCKETS_MS.len()],
    total: u64,
    sum_seconds: f64,
}

#[derive(Default)]
struct Counts {
    requests: BTreeMap<(&'static str, u16), u64>,
    latency: BTreeMap<&'static str, Latency>,
    forwarded: BTreeMap<(&'static str, &'static str), u64>,
    shadowed: BTreeMap<(&'static str, &'static str), u64>,
}

/// Every way a comparison ends. `not-ours` and `skipped` compared nothing, and
/// "none was different" means little when most of them were that.
pub const SHADOW_RESULTS: [&str; 4] = ["same", "different", "not-ours", "skipped"];

#[derive(Default)]
pub struct Metrics(Mutex<Counts>);

impl Metrics {
    /// Counters an alert watches start at zero. One that first appears as 1 has
    /// not increased, as far as Prometheus can tell, and the alert stays quiet.
    pub fn declare(&self, route: &'static str) {
        let mut counts = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        for reason in ["failed", "database-unavailable"] {
            counts.forwarded.entry((route, reason)).or_default();
        }
        for result in SHADOW_RESULTS {
            counts.shadowed.entry((route, result)).or_default();
        }
        for status in [200, 500, 502, 503, 504] {
            counts.requests.entry((route, status)).or_default();
        }
    }

    /// `route` is a template or a fixed label, never a path: an id in a label
    /// is a new time series per server.
    pub fn request(&self, route: &'static str, status: u16, took: Duration) {
        let mut counts = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *counts.requests.entry((route, status)).or_default() += 1;
        let latency = counts.latency.entry(route).or_default();
        latency.total += 1;
        latency.sum_seconds += took.as_secs_f64();
        for (slot, bound) in latency.counts.iter_mut().zip(BUCKETS_MS) {
            if took <= Duration::from_millis(bound) {
                *slot += 1;
            }
        }
    }

    /// A request Node answered, and why it was not answered here.
    pub fn forwarded(&self, route: &'static str, reason: &'static str) {
        let mut counts = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *counts.forwarded.entry((route, reason)).or_default() += 1;
    }

    /// An answer of Node's that we also worked out, and how ours compared.
    pub fn shadowed(&self, route: &'static str, result: &'static str) {
        let mut counts = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *counts.shadowed.entry((route, result)).or_default() += 1;
    }

    pub fn render(&self, pool: PoolStats, breaker: &Breaker) -> String {
        let counts = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut out = String::from("# TYPE pqp_http_requests_total counter\n");
        for ((route, status), count) in &counts.requests {
            let _ = writeln!(
                out,
                "pqp_http_requests_total{{route=\"{route}\",status=\"{status}\"}} {count}"
            );
        }
        for (name, label, series) in [
            ("pqp_forwarded_total", "reason", &counts.forwarded),
            ("pqp_shadow_total", "result", &counts.shadowed),
        ] {
            let _ = writeln!(out, "# TYPE {name} counter");
            for ((route, value), count) in series {
                let _ = writeln!(
                    out,
                    "{name}{{route=\"{route}\",{label}=\"{value}\"}} {count}"
                );
            }
        }
        out.push_str("# TYPE pqp_http_request_seconds histogram\n");
        for (route, latency) in &counts.latency {
            const NAME: &str = "pqp_http_request_seconds";
            for (count, bound) in latency.counts.iter().zip(BUCKETS_MS) {
                let le = bound as f64 / 1000.0;
                let _ = writeln!(
                    out,
                    "{NAME}_bucket{{route=\"{route}\",le=\"{le}\"}} {count}"
                );
            }
            let Latency {
                total, sum_seconds, ..
            } = latency;
            let _ = writeln!(
                out,
                "{NAME}_bucket{{route=\"{route}\",le=\"+Inf\"}} {total}"
            );
            let _ = writeln!(out, "{NAME}_sum{{route=\"{route}\"}} {sum_seconds}");
            let _ = writeln!(out, "{NAME}_count{{route=\"{route}\"}} {total}");
        }
        for (name, kind, value) in [
            ("pqp_db_pool_in_use", "gauge", pool.in_use as u64),
            ("pqp_db_pool_max", "gauge", pool.max as u64),
            ("pqp_db_pool_waiting", "gauge", pool.waiting as u64),
            (
                "pqp_db_breaker_closed",
                "gauge",
                u64::from(breaker.state() == State::Closed),
            ),
            ("pqp_db_breaker_opened_total", "counter", breaker.opened()),
            (
                "pqp_db_breaker_rejected_total",
                "counter",
                breaker.rejected(),
            ),
        ] {
            let _ = writeln!(out, "# TYPE {name} {kind}\n{name} {value}");
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_route_reads_as_one_series_and_its_buckets_add_up() {
        let metrics = Metrics::default();
        metrics.request("GET /a/:id", 200, Duration::from_millis(3));
        metrics.request("GET /a/:id", 200, Duration::from_millis(30));
        let text = metrics.render(
            PoolStats {
                in_use: 1,
                max: 4,
                waiting: 0,
            },
            &Breaker::new(true),
        );
        for line in [
            r#"pqp_http_requests_total{route="GET /a/:id",status="200"} 2"#,
            r#"pqp_http_request_seconds_bucket{route="GET /a/:id",le="0.005"} 1"#,
            r#"pqp_http_request_seconds_bucket{route="GET /a/:id",le="+Inf"} 2"#,
            "pqp_db_breaker_closed 1",
        ] {
            assert!(text.lines().any(|l| l == line), "missing {line}\n{text}");
        }
    }

    /// A comparison that never happened looks like one that found nothing.
    #[test]
    fn every_shadow_result_is_there_from_the_start_and_on_the_dashboard() {
        let metrics = Metrics::default();
        metrics.declare("GET /a");
        let stats = PoolStats {
            in_use: 0,
            max: 1,
            waiting: 0,
        };
        let text = metrics.render(stats, &Breaker::new(true));
        for result in SHADOW_RESULTS {
            let line = format!("pqp_shadow_total{{route=\"GET /a\",result=\"{result}\"}} 0");
            assert!(text.contains(&line), "missing {line}");
        }
        let board = include_str!("../../../../tools/monitoring/grafana-dashboard-rust.json");
        assert!(board.contains("sum by (result) (increase(pqp_shadow_total["));
        assert!(board.contains(r#"pqp_shadow_total{result=\"not-ours\"}"#));
    }
}
