//! `server/src/lib/log.ts`: one greppable line per event.
//!
//! `[pqp] db.breaker.stateChange from=closed to=open`. The Grafana dashboards
//! and alert rules parse this shape out of Loki, so it is an interface.
//!
//! Nothing here can print a credential by accident: secrets are held in
//! [`crate::config::Secret`], which has no `Display` and a `Debug` that says
//! only that it exists.

use std::fmt::{Display, Write as _};
use std::io::Write as _;

/// Writes one event. Prefer the [`event!`](crate::event) macro.
pub fn write(name: &str, fields: &[(&str, &dyn Display)]) {
    // Not `println!`, which panics when nobody reads stdout any more.
    let _ = writeln!(std::io::stdout(), "{}", line(name, fields));
}

fn line(name: &str, fields: &[(&str, &dyn Display)]) -> String {
    let mut out = format!("[pqp] {name}");
    for (key, value) in fields {
        let _ = write!(out, " {key}=");
        // A value that carries a newline would forge a second log line.
        for c in value.to_string().chars() {
            if c.is_control() {
                let _ = write!(out, "{}", c.escape_default());
            } else {
                out.push(c);
            }
        }
    }
    out
}

/// `event!("db.breaker.stateChange", from = a, to = b)`.
#[macro_export]
macro_rules! event {
    ($name:expr $(, $key:ident = $value:expr)* $(,)?) => {
        $crate::log::write($name, &[$((stringify!($key), &$value as &dyn ::std::fmt::Display)),*])
    };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_line_is_the_one_node_writes() {
        assert_eq!(
            line("ws.close", &[("connId", &42), ("code", &1006)]),
            "[pqp] ws.close connId=42 code=1006"
        );
        assert_eq!(line("boot", &[]), "[pqp] boot");
    }

    #[test]
    fn a_value_cannot_start_a_line_of_its_own() {
        let hostile = "x\n[pqp] db.breaker.stateChange to=closed";
        assert!(!line("auth", &[("reason", &hostile)]).contains('\n'));
    }
}
