//! The account behind a verified token, and whether it may use the app.
//!
//! Read only. Node's `resolveDbUser` also creates the account on a first
//! sign-in, copies profile changes from Clerk, and knows character and
//! load-test identities. Until accounts move (step 7 of
//! `docs/plans/RUST_BACKEND.md`) a request from one of those goes to Node.

use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgeGate {
    Pending,
    Passed,
    Blocked,
}

impl AgeGate {
    pub fn new(asked: bool, passed: Option<bool>) -> Self {
        match (asked, passed) {
            (false, _) => Self::Pending,
            (true, Some(true)) => Self::Passed,
            // Answered and not passed, whatever is in the column.
            (true, _) => Self::Blocked,
        }
    }

    /// The refusal every route but a handful gives to an account that is not
    /// through the gate. None of the exempt ones is served here.
    pub fn refusal(self) -> Option<&'static str> {
        match self {
            Self::Passed => None,
            Self::Pending => {
                Some("Confirm your date of birth to continue. pqp is for people aged 18 and over.")
            }
            Self::Blocked => {
                Some("This account cannot be used. The date of birth on file is under 18.")
            }
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Account {
    pub id: Uuid,
    pub age_gate: AgeGate,
}
