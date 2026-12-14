#!/usr/bin/env bash
# Adds the Apache-2.0 license header to every source file git knows about
# (tracked or staged). Safe to re-run: a file that already carries an
# SPDX-License-Identifier near its top is left alone.
#
#   scripts/add-license-headers.sh           # add missing headers
#   scripts/add-license-headers.sh --check   # list files missing one; exit 1 if any
#
# LICENSE_HOLDER and LICENSE_YEAR override the defaults below.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

holder="${LICENSE_HOLDER:-Urai AI Corp.}"
year="${LICENSE_YEAR:-2026}"

# Extensions that get a header.
include='\.(rs|ts|tsx|css|sh)$'
# Files that must not: generated ones (regenerating them would drop the header)
# and anything else listed here.
exclude='^ob-frontend/app/lib/generated/|^ob-service/migrations/|^ob-frontend/app/components/ui/'

check=false
[ "${1:-}" = "--check" ] && check=true

missing=0
added=0

has_header() {
  head -n 5 "$1" | grep -q 'SPDX-License-Identifier'
}

header_for() {
  case "$1" in
    *.css)
      printf '/*\n * Copyright %s %s\n * SPDX-License-Identifier: Apache-2.0\n */\n\n' "$year" "$holder" ;;
    *.sh)
      printf '# Copyright %s %s\n# SPDX-License-Identifier: Apache-2.0\n\n' "$year" "$holder" ;;
    *)
      printf '// Copyright %s %s\n// SPDX-License-Identifier: Apache-2.0\n\n' "$year" "$holder" ;;
  esac
}

while IFS= read -r file; do
  [ -f "$file" ] || continue
  has_header "$file" && continue

  if $check; then
    echo "missing header: $file"
    missing=$((missing + 1))
    continue
  fi

  tmp="$(mktemp)"
  if head -n 1 "$file" | grep -q '^#!'; then
    # Keep the shebang on the first line.
    { head -n 1 "$file"; header_for "$file"; tail -n +2 "$file"; } > "$tmp"
  else
    { header_for "$file"; cat "$file"; } > "$tmp"
  fi
  # Overwrite in place so the file keeps its permissions.
  cat "$tmp" > "$file"
  rm -f "$tmp"
  added=$((added + 1))
done < <(git ls-files | grep -E "$include" | grep -Ev "$exclude")

if $check; then
  [ "$missing" -eq 0 ] && echo "all source files carry a license header"
  [ "$missing" -eq 0 ]
else
  echo "added a license header to $added file(s)"
fi
