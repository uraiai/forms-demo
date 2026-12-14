// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

/** A page with a speech tail: the form and the conversation in one mark. */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <rect x="2" y="2" width="28" height="24" rx="8" fill="var(--indigo-700)" />
      <path d="M9 26 L9 31 L15 26 Z" fill="var(--indigo-700)" />
      <rect x="8" y="9" width="16" height="2.5" rx="1.25" fill="var(--indigo-100)" />
      <rect x="8" y="15" width="10" height="2.5" rx="1.25" fill="var(--indigo-300)" />
    </svg>
  );
}
