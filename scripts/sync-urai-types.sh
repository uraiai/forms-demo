#!/usr/bin/env bash
# Copyright 2026 Urai AI Corp.
# SPDX-License-Identifier: Apache-2.0

# Copies the ts-rs form-document types into ob-urai-lib.
#
# `ob-frontend/app/lib/generated/schema.ts` is the only generated part of the
# wire contract; ts-rs writes it during `cargo test` (a FULL run -- a filtered
# one only writes the types whose modules ran, leaving a partial file). The
# Urai library cannot import across repos, so it carries a copy.
#
# Everything else the library types -- the response envelopes -- is hand-
# mirrored from `ob-frontend/app/lib/types.ts`, because the handlers build
# those with `json!{}` and ts-rs never sees them.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src="$root/ob-frontend/app/lib/generated/schema.ts"
dst="$root/ob-urai-lib/schema.ts"

[ -f "$src" ] || { echo "missing $src -- run a full 'cargo test' first" >&2; exit 1; }

{
  echo "// Copied from ob-frontend/app/lib/generated/schema.ts by"
  echo "// scripts/sync-urai-types.sh. Do not edit here."
  echo "//"
  echo "// The original is generated from the Rust types by ts-rs during a full"
  echo "// 'cargo test'. Re-run that, then re-run this script."
  echo
  cat "$src"
} > "$dst"

echo "synced -> $dst"
