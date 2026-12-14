// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import terms from "~/legal/terms.html?raw";
import { LegalPage } from "~/components/legal-page";

export function meta() {
  return [
    { title: "Terms of Service — Forms Demo" },
    { name: "description", content: "Placeholder terms of service for the Forms demo." },
  ];
}

export default function Terms() {
  return <LegalPage html={terms} />;
}
