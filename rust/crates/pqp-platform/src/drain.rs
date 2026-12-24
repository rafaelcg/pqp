//! `server/src/lib/drain.ts`, the HTTP half: go red, wait for the proxy to
//! notice, finish what is in flight, leave.
//!
//! The paced closing of WebSockets arrives with the first socket this process
//! holds; there is none today.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tokio::signal::unix::{SignalKind, signal};

/// `/health` is red for this long before the listener closes. The proxy checks
/// every five seconds, and retries a refused connection on the other upstream,
/// so this only has to cover requests already on their way.
pub const SETTLE: Duration = Duration::from_secs(2);
/// From the signal. The container is killed at sixty seconds.
pub const HARD_DEADLINE: Duration = Duration::from_secs(25);

#[derive(Clone, Default)]
pub struct Drain(Arc<AtomicBool>);

impl Drain {
    pub fn is_draining(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }

    pub fn begin(&self) {
        self.0.store(true, Ordering::Relaxed);
    }

    /// Resolves once SIGTERM or SIGINT has arrived and the settle has passed.
    pub async fn until_settled(&self) -> std::io::Result<()> {
        let (mut term, mut int) = (
            signal(SignalKind::terminate())?,
            signal(SignalKind::interrupt())?,
        );
        let name = tokio::select! {
            _ = term.recv() => "SIGTERM",
            _ = int.recv() => "SIGINT",
        };
        self.begin();
        crate::event!("server.drain", signal = name, settleMs = SETTLE.as_millis());
        tokio::spawn(async {
            tokio::time::sleep(HARD_DEADLINE).await;
            crate::event!("server.drain.deadline", afterMs = HARD_DEADLINE.as_millis());
            std::process::exit(0);
        });
        tokio::time::sleep(SETTLE).await;
        Ok(())
    }
}
