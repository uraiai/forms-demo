// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Every function here takes an `&OrgId` that only the auth extractors can
//! mint, so a query cannot be issued without a tenancy scope. Handlers never
//! build SQL themselves.
//!
//! Three exceptions, all because the org is what the lookup *establishes*
//! rather than what scopes it: `participants` is scoped by a verified session,
//! `agent_keys::resolve` takes a bare secret, and `knowledge` serves the
//! background worker, which acts for no tenant and is handed ids rather than
//! asked to find them. Everything else in either module still takes an
//! `&OrgId`.
pub mod agent_keys;
pub mod attachments;
pub mod cards;
pub mod forms;
pub mod invitations;
pub mod knowledge;
pub mod nav;
pub mod participants;
pub mod projects;
pub mod search;
pub mod submissions;
