//! draughtsnet client for the Limakhos lidraughts fork.
//!
//! The lidraughts `draughtsnet` module is a fishnet clone for Scan. This crate speaks the same
//! HTTP/JSON protocol (see `modules/draughtsnet/src/main/JsonApi.scala` and
//! `app/controllers/Draughtsnet.scala` in the fork) but answers with `makhos-engine`, so the fork
//! can play against the computer (levels 1-8) and run post-game analysis for Thai Draughts.

pub mod client;
pub mod config;
pub mod convert;
pub mod protocol;
pub mod worker;
