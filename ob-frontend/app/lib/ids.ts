// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

/**
 * Ids for sections, fields and options are minted here in the builder and only
 * validated server-side, so adding a field costs no round-trip.
 *
 * They must be opaque and stable for the life of the form: every answer,
 * attachment and analytic keys off a bare field id, so a label-derived or
 * positional id would silently corrupt data the moment someone renames or
 * reorders. The server enforces the `<prefix>_` shape, url-safe characters, and
 * uniqueness across the whole document.
 */
const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

function suffix(length = 12): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join("");
}

export const newSectionId = () => `sec_${suffix()}`;
export const newFieldId = () => `fld_${suffix()}`;
export const newOptionId = () => `opt_${suffix()}`;
