-- Long-lived API keys for machine callers -- today, the Urai agent library.
--
-- This is the third credential tree. The other two are a Clerk session JWT
-- (browser and our own server) and the participant cookie; see
-- `src/routes/mod.rs`. Only this one and the Clerk one resolve to an `OrgCtx`,
-- because both are *team* credentials naming an org and a role. The
-- participant tree stays disjoint from all of them.
--
-- The short-lived agent session token is deliberately NOT here: it is a signed
-- HS256 JWT that this service mints and verifies from `AGENT_TOKEN_SECRET`
-- alone, so it needs no row. A key is stored because a key must be revocable.
--
-- `token_hash` follows `invitations.token_hash` exactly: 32 bytes of CSPRNG
-- output, SHA-256 at rest, never the secret. See `src/auth/token.rs` for why
-- SHA-256 rather than a slow KDF -- rows are looked up *by* hash.
CREATE TABLE agent_api_keys (
    id                       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    clerk_org_id             text        NOT NULL,

    -- What a human called it, so the settings list is readable.
    name                     text        NOT NULL,

    token_hash               bytea       NOT NULL UNIQUE,
    -- The displayable head of the secret (`ob_sk_` plus a few characters), so a
    -- key can be identified in a list without storing anything that can be
    -- replayed.
    prefix                   text        NOT NULL,

    -- The role this key acts with. Held on the row rather than taken from the
    -- creator's live Clerk role: a key must not silently gain admin because the
    -- person who made it was later promoted.
    role                     text        NOT NULL DEFAULT 'member'
                                         CHECK (role IN ('admin', 'member')),

    created_by_clerk_user_id text        NOT NULL,

    -- Advisory only in the list; expiry is enforced in the lookup query.
    expires_at               timestamptz,
    revoked_at               timestamptz,
    -- Written on use, best-effort and unconditionally, so an audit can answer
    -- "is this key still in use" before anyone revokes it.
    last_used_at             timestamptz,

    created_at               timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX agent_api_keys_org_idx ON agent_api_keys (clerk_org_id, created_at DESC);
