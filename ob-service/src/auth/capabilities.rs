// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Who may do what, as one table.
//!
//! Before this, authorization was three separate ideas in three places: every
//! `/api` route required an [`OrgCtx`] and therefore *some* member of *some*
//! org; [`RequireHuman`] refused machine credentials on the credential-minting
//! routes; and tenancy was carried by `&OrgId` into every repository call. What
//! there was no place for was the middle question -- "may **this** caller do
//! **this** thing" -- so the answer was "yes, if they are in the org", spread
//! implicitly across forty handlers.
//!
//! [`allows`] is that answer, written once. A handler declares what it needs in
//! its signature:
//!
//! ```ignore
//! pub async fn search(
//!     allow: Allow<caps::SearchResponses>,
//!     State(state): State<AppState>,
//!     Json(body): Json<SearchBody>,
//! ) -> Result<Json<serde_json::Value>, AppError> {
//!     let ctx = &allow.ctx;
//! ```
//!
//! which keeps the property the rest of `auth` is built on: the permission is
//! in the type, so auditing the surface stays a grep over handler signatures
//! rather than a reading of handler bodies. Use [`OrgCtx::require`] instead
//! only when the capability depends on the request body -- search does this,
//! because one call can ask for forms, responses, or both.
//!
//! ## What this does not decide
//!
//! **Tenancy.** [`OrgId`] does that, and it is a stronger mechanism: a
//! repository function taking `&OrgId` cannot be called with an id from a path
//! or a body at all. A capability says what a caller may do *inside* their own
//! organization. Nothing here can be the reason a row from another one is
//! returned, and nothing here should be relied on as though it could.
//!
//! **How the caller proved who they are.** That is [`AuthMethod`], and the two
//! compose: `AgentCredentialManage` below is the capability form of the rule
//! [`RequireHuman`] already enforces, and it is the only one that reads
//! `method` for a reason that is about credentials rather than about roles.
//!
//! ## Changing the policy
//!
//! Today the matrix grants every form-owner capability to both roles and all
//! three team credentials -- which is what the routes already did before this
//! file existed, stated rather than assumed. It is deliberately a no-op
//! refactor for the existing routes: a table that changes behaviour on the day
//! it is introduced cannot be reviewed against the behaviour it replaces.
//!
//! Narrowing what a credential may do is one line here rather than an edit
//! per route. `FormDelete =>
//! role == OrgRole::Admin && !method.is_machine()` is the whole of "only a
//! human admin may delete a form".
//!
//! [`OrgId`]: crate::auth::ids::OrgId
//! [`RequireHuman`]: crate::auth::extract::RequireHuman

use std::marker::PhantomData;

use axum::extract::FromRequestParts;
use axum::http::request::Parts;

use crate::auth::extract::{AuthMethod, OrgCtx, OrgRole};
use crate::error::AppError;
use crate::state::AppState;

/// One thing a caller may or may not do.
///
/// Named for the act, not for the route: `ResponseExport` rather than
/// `GetExportCsv`, so that a second way to pull every response down has an
/// obvious answer to "which capability is that" instead of gaining its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Capability {
    /// Read forms, their versions, their fields, and the logic preview.
    FormRead,
    /// Save a draft.
    FormWrite,
    /// Promote a draft, which is what participants then see.
    FormPublish,
    /// Archive or unarchive.
    FormArchive,
    /// Delete outright. Refused by the service anyway while the form has cards.
    FormDelete,
    /// Decide who reaches a form and what helps them: open it to
    /// self-registration through its join link, and turn the participant
    /// assistant on or off.
    FormAccessManage,

    /// Read responses: the table, one response, the analytics, an attachment.
    ResponseRead,
    /// Pull every response down at once, as CSV.
    ResponseExport,

    /// Invite participants, and resend an invitation.
    InvitationManage,

    ProjectRead,
    ProjectWrite,

    /// Free-text search over form titles, questions and options.
    SearchForms,
    /// Free-text search over what participants answered and uploaded.
    ///
    /// Separate from [`Capability::ResponseRead`] on purpose. Reading one
    /// response is a decision about one person; searching every CV in the
    /// organization for a phrase is a different act with a different blast
    /// radius, and an organization that wants the first without the second
    /// should not have to give up both.
    SearchResponses,

    /// Mint an agent session token, and create or revoke an `ob_sk_` key.
    AgentCredentialManage,

    /// Organization-level settings. Nothing reaches this yet; it is here
    /// because the rule (`admin`, and a person) is already decided, and a
    /// route that needs it should find it rather than invent a fourth guard.
    #[allow(dead_code)]
    OrgManage,
}

impl Capability {
    /// For logs and for the `forbidden` response's detail.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::FormRead => "form.read",
            Self::FormWrite => "form.write",
            Self::FormPublish => "form.publish",
            Self::FormArchive => "form.archive",
            Self::FormDelete => "form.delete",
            Self::FormAccessManage => "form.access_manage",
            Self::ResponseRead => "response.read",
            Self::ResponseExport => "response.export",
            Self::InvitationManage => "invitation.manage",
            Self::ProjectRead => "project.read",
            Self::ProjectWrite => "project.write",
            Self::SearchForms => "search.forms",
            Self::SearchResponses => "search.responses",
            Self::AgentCredentialManage => "agent_credential.manage",
            Self::OrgManage => "org.manage",
        }
    }
}

/// The matrix. Every authorization decision in the service passes through here.
///
/// Read it as a table, and keep it one: a capability whose rule needs a
/// database read does not belong in it. That rule is about a *row* -- whether
/// this form is archived, whether this submission is theirs -- and rows are the
/// repository's business, scoped by `&OrgId`.
pub fn allows(role: OrgRole, method: AuthMethod, cap: Capability) -> bool {
    use Capability::*;

    match cap {
        // Everything a form owner does. Both roles, and all three team
        // credentials: an agent session token acts *for* a member, so it must
        // reach what that member reaches or the agent is useless beside them.
        FormRead | FormWrite | FormPublish | FormArchive | FormDelete | ResponseRead
        | ResponseExport | InvitationManage | ProjectRead | ProjectWrite | SearchForms
        | SearchResponses => true,

        // Managing credentials is a human act. If an agent token could reach
        // the endpoint that mints agent tokens, a ten-minute credential would
        // renew itself forever and revoking a key would not revoke the keys it
        // had already issued.
        AgentCredentialManage => !method.is_machine(),

        // Both roles, but a person. Making a form public lets strangers in, and
        // the team-side agent reads what strangers wrote -- so an agent that
        // could flip this could be talked into it by a participant's answer.
        // Turning the participant assistant on is the same kind of decision
        // about what a stranger gets to talk to.
        FormAccessManage => !method.is_machine(),

        // Admin, and a person. Note the staleness window on the role: Clerk
        // refreshes a session token about every 60 seconds, so a just-demoted
        // admin keeps `admin` here for up to a minute.
        OrgManage => role == OrgRole::Admin && !method.is_machine(),
    }
}

impl OrgCtx {
    /// Whether this caller holds a capability.
    pub fn can(&self, cap: Capability) -> bool {
        allows(self.role, self.method, cap)
    }

    /// [`Self::can`], as a `?`-able check.
    ///
    /// For a capability the request body decides. When the handler knows what
    /// it needs before it reads anything, put [`Allow`] in the signature
    /// instead so the check cannot be forgotten.
    pub fn require(&self, cap: Capability) -> Result<(), AppError> {
        if self.can(cap) {
            return Ok(());
        }

        tracing::warn!(
            capability = cap.as_str(),
            role = self.role.as_str(),
            method = self.method.as_str(),
            "capability refused"
        );
        Err(AppError::Forbidden)
    }
}

/// A [`Capability`] lifted to a type, so a handler can name one in its
/// signature.
///
/// `Capability` cannot be a const generic parameter on stable Rust, and an
/// extractor per capability would be fourteen near-identical impls that drift.
/// A marker type costs three lines in [`caps`] and gives `Allow<C>` one impl.
pub trait Cap {
    const CAPABILITY: Capability;
}

/// The marker types. One per [`Capability`], same name.
pub mod caps {
    use super::{Cap, Capability};

    macro_rules! cap {
        ($($name:ident),+ $(,)?) => {$(
            // The table is deliberately complete. A capability no route takes
            // yet -- `OrgManage` today -- is policy waiting for a feature, not
            // something to delete and rediscover later.
            #[allow(dead_code)]
            #[derive(Debug, Clone, Copy)]
            pub struct $name;
            impl Cap for $name {
                const CAPABILITY: Capability = Capability::$name;
            }
        )+};
    }

    cap!(
        FormRead,
        FormWrite,
        FormPublish,
        FormArchive,
        FormDelete,
        FormAccessManage,
        ResponseRead,
        ResponseExport,
        InvitationManage,
        ProjectRead,
        ProjectWrite,
        SearchForms,
        SearchResponses,
        AgentCredentialManage,
        OrgManage,
    );
}

/// An authenticated caller that holds `C`.
///
/// Authenticates exactly as [`OrgCtx`] does, then checks the matrix. A handler
/// taking one cannot run without the capability, which is the same argument the
/// `OrgId` newtype makes about tenancy: the compiler enforces what a review
/// convention otherwise has to.
#[derive(Debug, Clone)]
pub struct Allow<C: Cap> {
    pub ctx: OrgCtx,
    _cap: PhantomData<C>,
}

impl<C: Cap> std::ops::Deref for Allow<C> {
    type Target = OrgCtx;

    fn deref(&self) -> &Self::Target {
        &self.ctx
    }
}

impl<C: Cap> FromRequestParts<AppState> for Allow<C> {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let ctx = OrgCtx::from_request_parts(parts, state).await?;
        ctx.require(C::CAPABILITY)?;

        Ok(Self {
            ctx,
            _cap: PhantomData,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The table as it stands. This test is the changelog: a tightening should
    /// change a line here in the same commit that changes [`allows`].
    #[test]
    fn a_member_does_everything_a_form_owner_does() {
        for cap in [
            Capability::FormRead,
            Capability::FormWrite,
            Capability::FormPublish,
            Capability::FormArchive,
            Capability::FormDelete,
            Capability::ResponseRead,
            Capability::ResponseExport,
            Capability::InvitationManage,
            Capability::ProjectRead,
            Capability::ProjectWrite,
            Capability::SearchForms,
            Capability::SearchResponses,
        ] {
            assert!(
                allows(OrgRole::Member, AuthMethod::Human, cap),
                "{} should be granted to a member",
                cap.as_str()
            );
        }
    }

    /// The agent acts for a member and must reach what that member reaches --
    /// otherwise the chat beside a response can read less than the page it is
    /// drawn on, which reads as a bug rather than as a policy.
    #[test]
    fn an_agent_reaches_what_the_member_it_acts_for_reaches() {
        for method in [AuthMethod::AgentSession, AuthMethod::ApiKey] {
            assert!(allows(OrgRole::Member, method, Capability::ResponseRead));
            assert!(allows(OrgRole::Member, method, Capability::SearchResponses));
            assert!(allows(OrgRole::Member, method, Capability::SearchForms));
        }
    }

    #[test]
    fn only_a_human_manages_credentials() {
        assert!(allows(
            OrgRole::Member,
            AuthMethod::Human,
            Capability::AgentCredentialManage
        ));

        for method in [AuthMethod::AgentSession, AuthMethod::ApiKey] {
            assert!(
                !allows(OrgRole::Admin, method, Capability::AgentCredentialManage),
                "a machine credential must not mint credentials"
            );
        }
    }

    #[test]
    fn only_a_human_manages_form_access() {
        assert!(allows(
            OrgRole::Member,
            AuthMethod::Human,
            Capability::FormAccessManage
        ));

        for method in [AuthMethod::AgentSession, AuthMethod::ApiKey] {
            assert!(
                !allows(OrgRole::Admin, method, Capability::FormAccessManage),
                "a machine credential must not open a form to the public"
            );
        }
    }

    #[test]
    fn org_management_needs_an_admin_and_a_person() {
        assert!(allows(
            OrgRole::Admin,
            AuthMethod::Human,
            Capability::OrgManage
        ));
        assert!(!allows(
            OrgRole::Member,
            AuthMethod::Human,
            Capability::OrgManage
        ));
        assert!(!allows(
            OrgRole::Admin,
            AuthMethod::AgentSession,
            Capability::OrgManage
        ));
    }

    /// Every capability has a distinct string, because they land in logs and a
    /// duplicate would make two different refusals indistinguishable.
    #[test]
    fn every_capability_names_itself_once() {
        let all = [
            Capability::FormRead,
            Capability::FormWrite,
            Capability::FormPublish,
            Capability::FormArchive,
            Capability::FormDelete,
            Capability::FormAccessManage,
            Capability::ResponseRead,
            Capability::ResponseExport,
            Capability::InvitationManage,
            Capability::ProjectRead,
            Capability::ProjectWrite,
            Capability::SearchForms,
            Capability::SearchResponses,
            Capability::AgentCredentialManage,
            Capability::OrgManage,
        ];

        let mut seen = std::collections::BTreeSet::new();
        for cap in all {
            assert!(seen.insert(cap.as_str()), "duplicate name {}", cap.as_str());
        }
        assert_eq!(seen.len(), all.len());
    }
}
