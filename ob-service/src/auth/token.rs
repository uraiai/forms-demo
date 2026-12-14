// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

//! Opaque tokens for participants.
//!
//! Two live here: the one emailed in a magic link, and the one held in the
//! session cookie after exchange. Both are 32 bytes of CSPRNG output, and only
//! their SHA-256 is stored.
//!
//! SHA-256 rather than argon2 or bcrypt is deliberate. We look the row up *by*
//! hash, so a deliberately slow KDF would turn every request into a full table
//! scan. The unique index on the hash is also what makes the comparison
//! constant-time, since no byte-by-byte compare against a candidate happens at
//! all.

use base64::Engine as _;
use rand::TryRng as _;
use sha2::{Digest, Sha256};

/// A freshly minted token: the secret to send, and the hash to store.
pub struct Token {
    pub secret: String,
    pub hash: Vec<u8>,
}

pub fn mint() -> Token {
    let mut bytes = [0u8; 32];
    // rand 0.10 renamed OsRng to SysRng; this is the OS CSPRNG, not a seeded
    // userspace generator.
    rand::rngs::SysRng
        .try_fill_bytes(&mut bytes)
        .expect("OS random number generator unavailable");

    let secret = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
    let hash = hash(&secret);

    Token { secret, hash }
}

pub fn hash(secret: &str) -> Vec<u8> {
    Sha256::digest(secret.as_bytes()).to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_url_safe_and_unpredictable() {
        let a = mint();
        let b = mint();
        assert_ne!(a.secret, b.secret);
        assert!(
            a.secret
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        );
        // 32 bytes base64url with no padding.
        assert_eq!(a.secret.len(), 43);
    }

    #[test]
    fn hashing_is_stable_and_matches_the_minted_hash() {
        let t = mint();
        assert_eq!(hash(&t.secret), t.hash);
        assert_ne!(hash("other"), t.hash);
        assert_eq!(t.hash.len(), 32);
    }
}
