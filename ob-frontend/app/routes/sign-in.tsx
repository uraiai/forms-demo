// Copyright 2026 Urai AI Corp.
// SPDX-License-Identifier: Apache-2.0

import { SignIn } from "@clerk/react-router";

export default function SignInPage() {
  return (
    <main className="flex min-h-screen items-center justify-center p-8">
      <SignIn />
    </main>
  );
}
