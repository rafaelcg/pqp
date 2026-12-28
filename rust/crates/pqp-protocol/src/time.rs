//! Timestamps the way `Date.prototype.toISOString` writes them.

use chrono::{DateTime, SecondsFormat, Utc};

/// `2026-12-24T12:00:00.123Z`: always milliseconds, always `Z`.
///
/// Postgres keeps microseconds and node-postgres drops the last three digits
/// when it builds a `Date`. Chrono truncates too, so the two agree; rounding
/// would put one row in two a millisecond ahead of what Node says.
pub fn to_iso_string(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn microseconds_are_dropped_and_never_rounded() {
        let at = DateTime::from_timestamp_micros(1_798_113_600_123_999).unwrap();
        assert_eq!(to_iso_string(at), "2026-12-24T12:00:00.123Z");
    }

    #[test]
    fn a_whole_second_still_carries_milliseconds() {
        let at = DateTime::from_timestamp(1_798_113_600, 0).unwrap();
        assert_eq!(to_iso_string(at), "2026-12-24T12:00:00.000Z");
    }
}
