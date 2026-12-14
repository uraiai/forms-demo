// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import privacy from "~/legal/privacy.html?raw";
import { LegalPage } from "~/components/legal-page";

export function meta() {
  return [
    { title: "Privacy Policy — Forms Demo" },
    { name: "description", content: "Placeholder privacy policy for the Forms demo." },
  ];
}

export default function Privacy() {
  return <LegalPage html={privacy} />;
}
