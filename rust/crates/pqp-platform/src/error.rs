//! Every way a request can fail, and what the caller is told.

use std::borrow::Cow;

use crate::db::DbError;

#[derive(Debug)]
pub enum ApiError {
    /// A refusal with a status and a sentence. The sentence is part of the
    /// contract: clients show some of them and match on others.
    Refused(u16, Cow<'static, str>),
    /// The breaker is open. 503, `Retry-After: 5`, `database_unavailable`.
    DatabaseUnavailable,
    /// Ours. The caller hears "Internal server error"; the log hears this.
    Internal(String),
}

impl ApiError {
    pub fn not_found(message: &'static str) -> Self {
        Self::Refused(404, message.into())
    }

    pub fn forbidden(message: &'static str) -> Self {
        Self::Refused(403, message.into())
    }
}

impl From<DbError> for ApiError {
    fn from(error: DbError) -> Self {
        match error {
            DbError::Unavailable => Self::DatabaseUnavailable,
            other => Self::Internal(other.to_string()),
        }
    }
}
