//! What pqp says on the wire, and the pure rules both sides agree on.
//!
//! The source of truth is still `packages/shared` (Zod, TypeScript). This crate
//! holds the Rust spelling of the parts a Rust piece serves, and nothing else:
//! a type arrives here in the same pull request as the first route or frame
//! that sends it. No I/O and no clock, so the desktop client can use it too.
//!
//! Field ORDER in these structs is part of the contract. `JSON.stringify`
//! writes keys in insertion order and several endpoints hash the serialized
//! bytes into an `ETag`, so the contract harness compares bytes, not trees.

pub mod configs;
pub mod permissions;
pub mod server_admin;
pub mod time;
