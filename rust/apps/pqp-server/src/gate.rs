//! A few places at Node, for the reads our own database did not answer.
//!
//! Whether waiting for one is worth it depends on Node, so that is what decides:
//!
//! - Places change hands: Node is answering, however busy it is. Wait.
//! - They do not: Node hangs on the same database we do, for as long as its own
//!   patience lasts, which is many seconds. Whoever has a place finds that out
//!   for everybody. Another wait would only delay the same refusal.

use std::pin::pin;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use tokio::sync::{Semaphore, SemaphorePermit};
use tokio::time::{Instant, sleep_until};

/// All places taken and nobody came or went for this long: Node is not
/// answering. Several times what one read took on a computer with far too much
/// to do.
const STILL: Duration = Duration::from_millis(750);
/// The longest wait for a place, while they do change hands.
const LONGEST: Duration = Duration::from_secs(5);

pub struct Gate {
    places: Semaphore,
    moved: Mutex<Instant>,
}

pub struct Turn<'a> {
    gate: &'a Gate,
    _place: SemaphorePermit<'a>,
}

impl Drop for Turn<'_> {
    // Before the place is given back, so that whoever waits sees it move.
    fn drop(&mut self) {
        self.gate.touch();
    }
}

impl Gate {
    pub fn new(places: usize) -> Self {
        Self {
            places: Semaphore::new(places),
            moved: Mutex::new(Instant::now()),
        }
    }

    /// `None`: they are all taken, and waiting is no use.
    pub async fn enter(&self) -> Option<Turn<'_>> {
        let give_up = Instant::now() + LONGEST;
        let mut place = pin!(self.places.acquire());
        loop {
            tokio::select! {
                biased;
                place = &mut place => {
                    self.touch();
                    return Some(Turn { gate: self, _place: place.ok()? });
                }
                () = sleep_until(give_up.min(self.still_at())) => {
                    if Instant::now() >= give_up.min(self.still_at()) {
                        return None;
                    }
                }
            }
        }
    }

    fn still_at(&self) -> Instant {
        *self.moved.lock().unwrap_or_else(PoisonError::into_inner) + STILL
    }

    fn touch(&self) {
        *self.moved.lock().unwrap_or_else(PoisonError::into_inner) = Instant::now();
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use tokio::time::sleep;

    use super::*;

    const PLACES: usize = 4;

    /// People who arrive at once, each `at_node` long with their place: how many
    /// got one, and the longest anybody waited.
    async fn crowd(gate: &Arc<Gate>, people: usize, at_node: Duration) -> (usize, Duration) {
        let everybody: Vec<_> = (0..people)
            .map(|_| {
                let gate = gate.clone();
                tokio::spawn(async move {
                    let from = Instant::now();
                    let turn = gate.enter().await;
                    let waited = from.elapsed();
                    if turn.is_some() {
                        sleep(at_node).await;
                    }
                    (turn.is_some(), waited)
                })
            })
            .collect();
        let (mut got, mut longest) = (0, Duration::ZERO);
        for one in everybody {
            let (entered, waited) = one.await.unwrap();
            got += usize::from(entered);
            longest = longest.max(waited);
        }
        (got, longest)
    }

    #[tokio::test(start_paused = true)]
    async fn a_node_that_answers_slowly_is_waited_for() {
        let gate = Arc::new(Gate::new(PLACES));
        // Eight turns of 0.3 s, one after the other.
        let (got, longest) = crowd(&gate, 32, Duration::from_millis(300)).await;
        assert_eq!(got, 32);
        assert!(longest > Duration::from_secs(2), "{longest:?}");
    }

    #[tokio::test(start_paused = true)]
    async fn a_node_that_hangs_is_not() {
        let gate = Arc::new(Gate::new(PLACES));
        let holding = tokio::spawn({
            let gate = gate.clone();
            async move { crowd(&gate, PLACES, Duration::from_secs(16)).await }
        });
        sleep(Duration::from_millis(1)).await;
        // The first to find them taken cannot know yet. Everybody after does.
        let (got, longest) = crowd(&gate, 8, Duration::ZERO).await;
        assert_eq!(got, 0);
        assert!(longest <= STILL, "{longest:?}");
        let (got, longest) = crowd(&gate, 8, Duration::ZERO).await;
        assert_eq!(got, 0);
        assert!(longest <= Duration::from_millis(2), "{longest:?}");
        // And once it is over, there are places again.
        assert_eq!(holding.await.unwrap().0, PLACES);
        assert_eq!(crowd(&gate, 8, Duration::ZERO).await.0, 8);
    }

    #[tokio::test(start_paused = true)]
    async fn no_wait_is_without_an_end() {
        let gate = Arc::new(Gate::new(PLACES));
        let (got, longest) = crowd(&gate, 200, Duration::from_millis(500)).await;
        assert!(got < 200);
        assert!(longest <= LONGEST + Duration::from_millis(2), "{longest:?}");
    }
}
