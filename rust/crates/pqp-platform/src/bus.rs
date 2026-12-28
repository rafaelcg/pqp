//! The listening half of `server/src/lib/bus-postgres.ts`.
//!
//! One session of its own, outside the pool, on the channel every Node process
//! publishes to. Nothing here publishes yet. A frame is a hint: whoever acts on
//! one must also be right without it, because frames sent while this is
//! disconnected are gone.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use serde::Deserialize;
use serde_json::Value;
use tokio::sync::mpsc;
use tokio_postgres::Client;
use tokio_postgres::types::Type;
use uuid::Uuid;

use crate::db::{Db, Statement};

const CHANNEL: &str = "pqp_cluster";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Frames waiting to be read. A process this far behind is better off starting
/// over than remembering: `resumed` puts right whatever it missed.
const BACKLOG: usize = 4096;
/// For fetching a frame that was too big to send.
const SPILL_TIMEOUT: Duration = Duration::from_secs(5);
const RETRY_FIRST: Duration = Duration::from_millis(500);
const RETRY_LAST: Duration = Duration::from_secs(30);

static SPILLED: Statement = Statement {
    name: "bus.spilled",
    sql: "SELECT payload FROM cluster_bus_payloads WHERE id = $1",
    params: &[Type::UUID],
};
pub static STATEMENTS: [&Statement; 1] = [&SPILLED];

/// The three shapes Node sends. A frame too big for `NOTIFY` is left in a table
/// and only its id is sent; a burst arrives as one batch.
#[derive(Deserialize)]
#[serde(untagged)]
enum Envelope {
    Spilled { spill: Uuid },
    Batch { batch: Vec<Value> },
    One(Frame),
}

#[derive(Deserialize)]
pub struct Frame {
    pub topic: String,
    #[serde(default)]
    pub data: Value,
}

#[derive(Default)]
pub struct Bus {
    connected: AtomicBool,
    frames: AtomicU64,
}

impl Bus {
    pub fn is_connected(&self) -> bool {
        self.connected.load(Ordering::Relaxed)
    }

    pub fn frames(&self) -> u64 {
        self.frames.load(Ordering::Relaxed)
    }

    /// Listens for ever. `resumed` runs after every connection, because of what
    /// may have been missed before it; `receive` runs once per frame, in order.
    pub async fn listen(&self, db: Arc<Db>, resumed: impl Fn(), receive: impl Fn(Frame)) {
        let mut pause = RETRY_FIRST;
        loop {
            let (send, mut payloads) = mpsc::channel(BACKLOG);
            let connecting = db.listen(CHANNEL, send);
            match tokio::time::timeout(CONNECT_TIMEOUT, connecting).await {
                Ok(Ok(client)) => {
                    crate::event!("bus.connected");
                    self.connected.store(true, Ordering::Relaxed);
                    pause = RETRY_FIRST;
                    resumed();
                    // Ends when the connection does: it holds the sender.
                    while let Some(payload) = payloads.recv().await {
                        if !self.dispatch(&client, &payload, &receive).await {
                            break;
                        }
                    }
                    self.connected.store(false, Ordering::Relaxed);
                    crate::event!("bus.error", message = "connection lost");
                }
                Ok(Err(error)) => crate::event!("bus.connectFailed", message = error),
                Err(_) => crate::event!("bus.connectFailed", message = "timed out"),
            }
            tokio::time::sleep(pause).await;
            pause = (pause * 2).min(RETRY_LAST);
        }
    }

    /// False when the connection no longer answers.
    async fn dispatch(&self, client: &Client, payload: &str, receive: &impl Fn(Frame)) -> bool {
        let envelope = match serde_json::from_str(payload) {
            Ok(Envelope::Spilled { spill }) => {
                let params = [(&spill as _, Type::UUID)];
                let fetch = client.query_typed(SPILLED.sql, &params);
                let Ok(row) = tokio::time::timeout(SPILL_TIMEOUT, fetch).await else {
                    return false;
                };
                let text = row
                    .ok()
                    .and_then(|rows| rows.first().map(|row| row.get::<_, String>(0)));
                match text {
                    Some(text) => serde_json::from_str(&text),
                    None => {
                        crate::event!("bus.spillMissing", id = spill);
                        return true;
                    }
                }
            }
            other => other,
        };
        let frames = match envelope {
            Ok(Envelope::One(frame)) => vec![frame],
            Ok(Envelope::Batch { batch }) => batch
                .into_iter()
                .filter_map(|item| serde_json::from_value(item).ok())
                .collect(),
            Ok(Envelope::Spilled { .. }) | Err(_) => {
                crate::event!("bus.badFrame", bytes = payload.len());
                return true;
            }
        };
        for frame in frames {
            self.frames.fetch_add(1, Ordering::Relaxed);
            receive(frame);
        }
        true
    }
}
