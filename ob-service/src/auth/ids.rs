// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

use std::fmt;

/// A Clerk organization id, and the tenancy key for every scoped query.
///
/// There is deliberately no public constructor and no `From<String>`: an
/// `OrgId` can only be minted inside `crate::auth`, from a verified token. A
/// repository function taking `&OrgId` therefore *cannot* be called with a
/// path parameter or request body, which turns "remember to scope this query"
/// from a review convention into a compile error.
#[derive(Debug, Clone, PartialEq, Eq, Hash, serde::Serialize)]
#[serde(transparent)]
pub struct OrgId(String);

/// A Clerk user id. Same construction rule as [`OrgId`].
#[derive(Debug, Clone, PartialEq, Eq, Hash, serde::Serialize)]
#[serde(transparent)]
pub struct ClerkUserId(String);

macro_rules! verified_id {
    ($t:ty) => {
        impl $t {
            pub(in crate::auth) fn from_verified_claim(value: String) -> Self {
                Self(value)
            }

            #[allow(dead_code)]
            pub fn as_str(&self) -> &str {
                &self.0
            }

            /// Escape hatch for tests only, so the slice-1 cross-tenant
            /// integration tests can seed rows for two orgs without going
            /// through Clerk.
            #[cfg(test)]
            #[allow(dead_code)]
            pub fn for_test(value: impl Into<String>) -> Self {
                Self(value.into())
            }
        }

        impl fmt::Display for $t {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }
    };
}

verified_id!(OrgId);
verified_id!(ClerkUserId);
